import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { AppError } from "../lib/AppError.js";
import * as billRepository from "../repositories/billRepository.js";
import { originalWaiter, toBillDto } from "./mappers.js";
import { sumNetPayments } from "../domain/paymentMath.js";
import type {
  BillLedgerRow,
  BillStatus,
  OrderType,
  PaymentMethodCode,
  PendingPrintedBillRow,
} from "@bit-bladi/types";

const BILLABLE_ORDER_STATUSES = ["SUBMITTED", "PREPARING", "READY", "SERVED", "PARTIALLY_PAID"];

function isUniqueConstraintError(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
}

async function nextCounterValue(tx: Prisma.TransactionClient, key: string): Promise<number> {
  const counter = await tx.counter.update({ where: { key }, data: { value: { increment: 1 } } });
  return counter.value;
}

/**
 * Gets the table's open bill, creating one if needed, and attaches any
 * orders sent since the bill was opened — this is how "combine orders"
 * (§12) works: a bill always covers every unpaid order in the session,
 * not a cashier-curated subset, so a second round sent after the bill
 * screen was first opened still gets folded in on the next fetch.
 *
 * `Bill.tableSessionId` is a unique column specifically so two concurrent
 * calls for the same table (e.g. a double-submit, or — as actually
 * happened during manual testing — React StrictMode double-invoking the
 * screen's on-mount effect) can't create two separate bills for one
 * session: the loser's `create` hits the unique constraint and falls back
 * to reading the winner's row instead of corrupting state.
 */
export async function getOrCreateBillForTable(tableId: string, cashierId: string) {
  const table = await prisma.restaurantTable.findUnique({ where: { id: tableId } });
  if (!table) {
    throw AppError.notFound("Table not found");
  }
  // The ONLINE pseudo-table has many open sessions at once, so "the open
  // session on this table" is not a question with one answer — the cashier
  // has to name the order (§ Online ordering).
  if (table.kind !== "DINE_IN") {
    throw AppError.badRequest(`${table.number} bills are per order — open them by tableSessionId`);
  }

  const session = await prisma.tableSession.findFirst({ where: { tableId, closedAt: null } });
  if (!session) {
    throw AppError.conflict("This table has no open orders to bill");
  }
  return getOrCreateBillForSession(session.id, cashierId);
}

/**
 * The same thing, addressed by session: one dine-in table's session, or one
 * online order. This is where the work actually happens —
 * getOrCreateBillForTable is the dine-in shorthand that resolves a table to
 * its single open session first. Splitting it this way is what lets an
 * online order reuse the bill, payment, receipt and accountability path
 * byte-for-byte instead of growing a parallel one.
 */
export async function getOrCreateBillForSession(tableSessionId: string, cashierId: string) {
  const session = await prisma.tableSession.findUnique({ where: { id: tableSessionId } });
  if (!session) {
    throw AppError.notFound("Session not found");
  }
  if (session.closedAt !== null) {
    throw AppError.conflict("This session has already been settled and closed");
  }

  let bill = await billRepository.findBillForSession(session.id);

  // Computed before creating a new bill: a session stays open even after
  // its only order is cancelled (or a cashier merely opens the bill screen
  // for a table with nothing currently owed) — don't manufacture a $0
  // bill with no orders in that case, or it shows up as a real "pending
  // bill" nobody actually placed (see shiftService's pending-bills check).
  const attachedOrderIds = new Set(bill?.orders.map((bo) => bo.orderId) ?? []);
  const eligibleOrders = await prisma.order.findMany({
    where: {
      tableSessionId: session.id,
      status: { in: BILLABLE_ORDER_STATUSES },
      id: { notIn: [...attachedOrderIds] },
    },
  });

  if (!bill && eligibleOrders.length === 0) {
    throw AppError.conflict("This table has no open orders to bill");
  }


  if (!bill) {
    try {
      bill = await prisma.$transaction(async (tx) => {
        // The waiter's printed bill already reserved this session's Bill #
        // (tableService.printBill) — take that same number so the printed
        // bill and the cashier's bill are one and the same.
        const billNumber = session.billNumber ?? (await nextCounterValue(tx, "bill_number"));
        return tx.bill.create({
          data: { billNumber, tableSessionId: session.id, cashierId, status: "OPEN", total: 0 },
          include: billRepository.billInclude,
        });
      });
    } catch (err) {
      if (!isUniqueConstraintError(err)) throw err;
      bill = await billRepository.findBillForSession(session.id);
    }
  }
  if (!bill) {
    throw AppError.conflict("Could not open a bill for this table — please try again");
  }

  if (eligibleOrders.length > 0) {
    try {
      await prisma.billOrder.createMany({
        data: eligibleOrders.map((order) => ({ billId: bill!.id, orderId: order.id })),
      });
    } catch (err) {
      // A concurrent request may have already attached the same order(s) — fine, nothing lost.
      if (!isUniqueConstraintError(err)) throw err;
    }
  }

  await recomputeBillTotal(bill.id);
  const updated = await billRepository.findBillById(bill.id);
  return toBillDto(updated!);
}

export async function getBill(id: string) {
  const bill = await billRepository.findBillById(id);
  if (!bill) {
    throw AppError.notFound("Bill not found");
  }
  return toBillDto(bill);
}

/**
 * Recomputes a bill's total from its currently-attached orders, excluding
 * any that were cancelled after being attached (§17) — a cancelled order
 * stays visible on the bill for transparency but no longer counts toward
 * what's owed. Called after opening/attaching orders and after a
 * cancellation is approved.
 */
export async function recomputeBillTotal(billId: string) {
  const bill = await billRepository.findBillById(billId);
  if (!bill) return;

  const newTotal = bill.orders
    .filter((bo) => bo.order.status !== "CANCELLED" && bo.order.status !== "VOIDED")
    .reduce((sum, bo) => sum + Number(bo.order.total), 0);

  await prisma.bill.update({ where: { id: billId }, data: { total: newTotal } });
}

/**
 * Every bill a waiter has printed that hasn't been fully paid, across the
 * whole restaurant — so a cashier on any shift can find and settle it, and
 * a waiter's printed-but-unpaid bills never vanish when cashiers change.
 * Printing a bill never means it was paid: a session only drops off this
 * list once its bill is PAID (which closes the session) or it's cancelled.
 *
 * The waiter's print happens before any Bill row exists (the cashier
 * creates it on opening), so a not-yet-opened one shows its orders' total
 * and a null bill number.
 */
export async function listPendingPrintedBills(filter: { waiterId?: string } = {}): Promise<PendingPrintedBillRow[]> {
  const sessions = await prisma.tableSession.findMany({
    where: { closedAt: null, billPrintedAt: { not: null } },
    include: {
      table: true,
      billPrintedBy: true,
      orders: {
        where: { status: { notIn: ["CANCELLED", "VOIDED"] } },
        include: { waiter: true },
        orderBy: { createdAt: "asc" },
      },
      bills: { include: { payments: true } },
    },
    orderBy: { billPrintedAt: "asc" },
  });

  const rows: PendingPrintedBillRow[] = [];
  for (const session of sessions) {
    const firstOrder = session.orders[0];
    if (!firstOrder) continue;
    if (filter.waiterId && firstOrder.waiterId !== filter.waiterId) continue;
    const bill = session.bills[0] ?? null;
    if (bill && bill.status !== "OPEN") continue;

    const amount = bill ? Number(bill.total) : session.orders.reduce((sum, o) => sum + Number(o.total), 0);
    const amountPaid = bill
      ? sumNetPayments(bill.payments.filter((p) => !p.voidedAt))
      : 0;
    rows.push({
      tableId: session.tableId,
      tableNumber: session.table.number,
      kind: session.table.kind as OrderType,
      tableSessionId: session.id,
      billId: bill?.id ?? null,
      billNumber: bill?.billNumber ?? null,
      orderNumbers: session.orders.map((o) => o.orderNumber),
      waiterName: firstOrder.waiter.name,
      amount: amount.toFixed(2),
      amountPaid: amountPaid.toFixed(2),
      balance: Math.max(0, amount - amountPaid).toFixed(2),
      printedAt: session.billPrintedAt!.toISOString(),
      printedByName: session.billPrintedBy?.name ?? null,
      paymentStatus: amountPaid > 0 ? "PARTIALLY_PAID" : "UNPAID",
    });
  }
  return rows;
}

/**
 * The permanent ownership record for recent bills (§ every bill must have
 * ownership) — read entirely from the existing Bill/Order/Payment rows.
 */
export async function getBillLedger(limit = 100): Promise<BillLedgerRow[]> {
  const bills = await prisma.bill.findMany({
    orderBy: { createdAt: "desc" },
    take: Math.min(Math.max(limit, 1), 500),
    include: {
      cashier: true,
      tableSession: { include: { table: true, billPrintedBy: true } },
      orders: { include: { order: { include: { waiter: true } } } },
      payments: { include: { method: true, cashier: true, confirmedBy: true }, orderBy: { createdAt: "asc" } },
      refunds: true,
      discrepancies: { where: { status: "OPEN" }, select: { id: true } },
    },
  });

  return bills.map((bill) => {
    // Tendered minus change — what the bill actually received.
    const received = sumNetPayments(bill.payments.filter((p) => !p.voidedAt));
    const due = Number(bill.total);
    const refunded = bill.refunds
      .filter((r) => r.status === "COMPLETED")
      .reduce((sum, r) => sum + Number(r.amount), 0);
    return {
      billId: bill.id,
      billNumber: bill.billNumber,
      tableNumber: bill.tableSession.table.number,
      orderNumbers: [...bill.orders]
        .sort((a, b) => a.order.createdAt.getTime() - b.order.createdAt.getTime())
        .map((bo) => bo.order.orderNumber),
      waiterName: originalWaiter(bill.orders)?.name ?? null,
      openedByName: bill.cashier.name,
      status: bill.status as BillStatus,
      amountDue: due.toFixed(2),
      amountReceived: received.toFixed(2),
      difference: (received - due).toFixed(2),
      refundedTotal: refunded.toFixed(2),
      printedAt: bill.tableSession.billPrintedAt ? bill.tableSession.billPrintedAt.toISOString() : null,
      printedByName: bill.tableSession.billPrintedBy?.name ?? null,
      payments: bill.payments.map((p) => ({
        paymentId: p.id,
        methodCode: p.method.code as PaymentMethodCode,
        channel: p.channel,
        reference: p.reference,
        amount: p.amount.minus(p.change).toString(),
        amountTendered: p.amount.toString(),
        change: p.change.toString(),
        recordedByName: p.cashier.name,
        confirmedByName: p.confirmedBy?.name ?? null,
        confirmedAt: p.confirmedAt ? p.confirmedAt.toISOString() : null,
        createdAt: p.createdAt.toISOString(),
        voided: p.voidedAt !== null,
      })),
      openDiscrepancies: bill.discrepancies.length,
      createdAt: bill.createdAt.toISOString(),
    };
  });
}

export async function findOpenBillIdForOrder(orderId: string): Promise<string | null> {
  const billOrder = await prisma.billOrder.findFirst({
    where: { orderId, bill: { status: "OPEN" } },
    select: { billId: true },
  });
  return billOrder?.billId ?? null;
}
