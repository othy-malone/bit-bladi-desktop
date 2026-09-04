import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { AppError } from "../lib/AppError.js";
import * as billRepository from "../repositories/billRepository.js";
import { toBillDto } from "./mappers.js";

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

  const session = await prisma.tableSession.findFirst({ where: { tableId, closedAt: null } });
  if (!session) {
    throw AppError.conflict("This table has no open orders to bill");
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
        const billNumber = await nextCounterValue(tx, "bill_number");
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

export async function findOpenBillIdForOrder(orderId: string): Promise<string | null> {
  const billOrder = await prisma.billOrder.findFirst({
    where: { orderId, bill: { status: "OPEN" } },
    select: { billId: true },
  });
  return billOrder?.billId ?? null;
}
