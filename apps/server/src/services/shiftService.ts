import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { isSqlite } from "../lib/env.js";
import { withSerializableRetry } from "../lib/serializableRetry.js";
import { AppError } from "../lib/AppError.js";
import * as businessDayRepository from "../repositories/businessDayRepository.js";
import { recordAuditLog } from "./auditService.js";
import { printShiftReportTicket } from "../printing/PrinterService.js";
import { toShiftDto } from "./mappers.js";
import type { RequestContext } from "./authService.js";
import type { PendingBillRow, ShiftBalanceDto, ShiftReportDto } from "@bit-bladi/types";

const shiftInclude = { cashier: true, closedBy: true, overrideBy: true } as const;

type ShiftActor = { id: string; role: string };

function assertOwnShiftOrManager(shift: { cashierId: string }, actor: ShiftActor) {
  const isManager = actor.role === "OWNER" || actor.role === "MANAGER";
  if (!isManager && shift.cashierId !== actor.id) {
    throw AppError.forbidden("This is not your shift");
  }
}

async function findShiftOrThrow(id: string) {
  const shift = await prisma.cashierShift.findUnique({ where: { id }, include: shiftInclude });
  if (!shift) {
    throw AppError.notFound("Shift not found");
  }
  return shift;
}

/**
 * The cashier's OPEN shift if they have one, else their most recently
 * CLOSED one — mirrors businessDayRepository's "fall back to the most
 * recently opened day" so the closing report stays visible right after
 * close instead of the screen appearing to reset to empty. The frontend
 * offers an explicit "Start New Shift" action rather than this silently
 * disappearing the moment a shift closes.
 */
export async function getMine(cashierId: string) {
  const open = await prisma.cashierShift.findFirst({ where: { cashierId, status: "OPEN" }, include: shiftInclude });
  const shift =
    open ?? (await prisma.cashierShift.findFirst({
      where: { cashierId, status: "CLOSED" },
      orderBy: { closedAt: "desc" },
      include: shiftInclude,
    }));
  return shift ? toShiftDto(shift) : null;
}

export async function list(status?: "OPEN" | "CLOSED") {
  const shifts = await prisma.cashierShift.findMany({
    where: status ? { status } : undefined,
    include: shiftInclude,
    orderBy: { openedAt: "desc" },
  });
  return shifts.map(toShiftDto);
}

export async function open(cashierId: string, openingCash: number, ctx: RequestContext) {
  const day = await businessDayRepository.findCurrent();
  if (!day) {
    throw AppError.conflict("No business day is currently open");
  }

  // The existence check and the create both run inside one transaction —
  // a double-click ("Start Shift" twice fast, plausible on a touch POS)
  // can no longer create two OPEN shifts for the same cashier. On SQLite
  // this fully closes the race (transactions serialize globally); on
  // Postgres, Serializable makes the second transaction abort with a
  // serialization failure — caught and retried by withSerializableRetry
  // (§ Phase 16 Postgres verification, 2026-09-07: this used to abort with
  // a raw 500 instead of the clean 409 below, since nothing retried the
  // failed transaction — only found by actually testing against real
  // Postgres, invisible on SQLite). A proper DB-level unique constraint
  // (partial unique index on cashierId WHERE status='OPEN') would be a
  // stronger, permanent fix but is a schema migration, left as a
  // follow-up rather than done inline here.
  const shift = await withSerializableRetry(() => prisma.$transaction(
    async (tx) => {
      const existing = await tx.cashierShift.findFirst({ where: { cashierId, status: "OPEN" } });
      if (existing) {
        throw AppError.conflict("You already have an open shift");
      }

      const counter = await tx.counter.update({
        where: { key: "shift_number" },
        data: { value: { increment: 1 } },
      });
      return tx.cashierShift.create({
        data: {
          shiftNumber: counter.value,
          businessDayId: day.id,
          cashierId,
          openingCash,
        },
        include: shiftInclude,
      });
    },
    isSqlite ? undefined : { isolationLevel: "Serializable" }
  ));

  await recordAuditLog({
    userId: cashierId,
    action: "SHIFT_OPENED",
    entityType: "CashierShift",
    entityId: shift.id,
    newValue: { shiftNumber: shift.shiftNumber, openingCash },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  return toShiftDto(shift);
}

const MPESA_CHANNELS = {
  PAYBILL: "M-Pesa Paybill",
  SEND_MONEY: "M-Pesa Send Money",
  POCHI: "M-Pesa Pochi la Biashara",
} as const;

/**
 * A shift's financial activity is everything this cashier rang up between
 * openedAt and closedAt-or-now — scoped by the existing Payment/Bill
 * cashierId columns rather than a new FK (§ design decision: no schema
 * duplication). Shared by the live balance preview, the close attempt, and
 * the final report, so all three always agree on the numbers.
 */
async function computeTotals(shift: { cashierId: string; openedAt: Date; closedAt: Date | null; openingCash: Prisma.Decimal }) {
  const windowEnd = shift.closedAt ?? new Date();

  const payments = await prisma.payment.findMany({
    where: {
      cashierId: shift.cashierId,
      createdAt: { gte: shift.openedAt, lte: windowEnd },
      voidedAt: null,
    },
    include: { method: true },
  });

  const cashSales = payments
    .filter((p) => p.method.code === "CASH")
    .reduce((sum, p) => sum + Number(p.amount), 0);
  const mpesaPayments = payments.filter((p) => p.method.code === "MPESA");
  const cardSales = payments
    .filter((p) => p.method.code === "CARD")
    .reduce((sum, p) => sum + Number(p.amount), 0);

  const byChannel = (channel: string) =>
    mpesaPayments.filter((p) => p.channel === channel).reduce((sum, p) => sum + Number(p.amount), 0);
  const mpesaPaybill = byChannel(MPESA_CHANNELS.PAYBILL);
  const mpesaSendMoney = byChannel(MPESA_CHANNELS.SEND_MONEY);
  const mpesaPochi = byChannel(MPESA_CHANNELS.POCHI);
  const mpesaTotal = mpesaPayments.reduce((sum, p) => sum + Number(p.amount), 0);

  const totalSales = cashSales + mpesaTotal + cardSales;
  const expectedCash = Number(shift.openingCash) + cashSales;

  // Defense in depth: the record-payment schema already refuses to create
  // an M-Pesa payment with no reference, so this should never find rows —
  // it exists to satisfy the "no incomplete/invalid payments" gate honestly
  // rather than assuming the invariant always held.
  const invalidPayments = mpesaPayments.filter((p) => !p.reference || p.reference.trim() === "");

  const pendingBillRows = await prisma.bill.findMany({
    where: { cashierId: shift.cashierId, status: "OPEN" },
    include: {
      payments: true,
      tableSession: { include: { table: true } },
      orders: { include: { order: { include: { waiter: true } } } },
    },
    orderBy: { createdAt: "asc" },
  });

  const pendingBills: PendingBillRow[] = pendingBillRows.map((bill) => {
    const amountPaid = bill.payments
      .filter((p) => !p.voidedAt)
      .reduce((sum, p) => sum + Number(p.amount), 0);
    return {
      billId: bill.id,
      billNumber: bill.billNumber,
      orderNumbers: bill.orders.map((bo) => bo.order.orderNumber),
      tableNumber: bill.tableSession.table.number,
      waiterName: bill.orders[0]?.order.waiter.name ?? null,
      total: bill.total.toString(),
      amountPaid: amountPaid.toString(),
      billPrintedAt: bill.tableSession.billPrintedAt ? bill.tableSession.billPrintedAt.toISOString() : null,
      paymentStatus: amountPaid > 0 ? "PARTIALLY_PAID" : "NOT_CONFIRMED",
      createdAt: bill.createdAt.toISOString(),
    };
  });

  const paidOrders = await prisma.bill.count({
    where: {
      cashierId: shift.cashierId,
      status: "PAID",
      createdAt: { gte: shift.openedAt, lte: windowEnd },
    },
  });

  // Cancellations/discounts aren't a cashier-specific action in this app
  // (they're requested/applied by waiters or decided by managers) — these
  // two figures are restaurant-wide activity during the shift's time
  // window, shown on the report for context, not scoped to this cashier.
  const windowOrders = await prisma.order.findMany({
    where: { createdAt: { gte: shift.openedAt, lte: windowEnd } },
  });
  const cancelledOrders = windowOrders.filter((o) => o.status === "CANCELLED").length;
  const discountsTotal = windowOrders.reduce((sum, o) => sum + Number(o.discountTotal), 0);

  return {
    expectedCash,
    cashSales,
    mpesaPaybill,
    mpesaSendMoney,
    mpesaPochi,
    mpesaTotal,
    cardSales,
    totalSales,
    invalidPaymentsCount: invalidPayments.length,
    pendingBills,
    paidOrders,
    cancelledOrders,
    discountsTotal,
  };
}

async function balanceFor(
  shift: Awaited<ReturnType<typeof findShiftOrThrow>>,
  cashCounted: number | null
): Promise<ShiftBalanceDto> {
  const totals = await computeTotals(shift);
  const isCashBalanced = cashCounted !== null && Math.abs(cashCounted - totals.expectedCash) < 0.005;
  const cashDifference = cashCounted !== null ? cashCounted - totals.expectedCash : null;

  const blockReasons: string[] = [];
  if (cashCounted === null) {
    blockReasons.push("Cash has not been counted yet");
  } else if (!isCashBalanced) {
    blockReasons.push(`Cash difference of KES ${cashDifference!.toFixed(2)} must be resolved`);
  }
  if (totals.pendingBills.length > 0) {
    blockReasons.push(`${totals.pendingBills.length} bill(s) are still pending payment`);
  }
  if (totals.invalidPaymentsCount > 0) {
    blockReasons.push(`${totals.invalidPaymentsCount} payment(s) have a missing or invalid reference`);
  }

  return {
    expectedCash: totals.expectedCash.toFixed(2),
    cashCounted: cashCounted !== null ? cashCounted.toFixed(2) : null,
    cashDifference: cashDifference !== null ? cashDifference.toFixed(2) : null,
    isCashBalanced,
    pendingBills: totals.pendingBills,
    invalidPaymentsCount: totals.invalidPaymentsCount,
    canCloseOrPrint: blockReasons.length === 0,
    blockReasons,
  };
}

export async function getBalance(shiftId: string, actor: ShiftActor, cashCounted?: number) {
  const shift = await findShiftOrThrow(shiftId);
  assertOwnShiftOrManager(shift, actor);
  const counted = cashCounted ?? (shift.cashCounted !== null ? Number(shift.cashCounted) : null);
  return balanceFor(shift, counted);
}

export async function getPendingBills(shiftId: string, actor: ShiftActor) {
  const shift = await findShiftOrThrow(shiftId);
  assertOwnShiftOrManager(shift, actor);
  const totals = await computeTotals(shift);
  return totals.pendingBills;
}

/**
 * Normal close: the cashier reports what they counted, the backend checks
 * it against §CRITICAL — cash balanced, no pending bills, no invalid
 * payments. Any failure leaves the shift OPEN and rejects with the reasons
 * (this is the actual enforcement point; the frontend disabling the button
 * is UX only, same convention as requireAuth/requireRole elsewhere).
 */
export async function close(shiftId: string, cashCounted: number, actor: ShiftActor, ctx: RequestContext) {
  const shift = await findShiftOrThrow(shiftId);
  assertOwnShiftOrManager(shift, actor);
  if (shift.status === "CLOSED") {
    throw AppError.conflict("This shift is already closed");
  }

  const balance = await balanceFor(shift, cashCounted);
  if (!balance.canCloseOrPrint) {
    throw AppError.conflict(balance.blockReasons.join("; "));
  }

  const updated = await prisma.cashierShift.update({
    where: { id: shift.id },
    data: {
      status: "CLOSED",
      closedAt: new Date(),
      cashCounted,
      cashDifference: 0,
      closedById: actor.id,
    },
    include: shiftInclude,
  });

  await recordAuditLog({
    userId: actor.id,
    action: "SHIFT_CLOSED",
    entityType: "CashierShift",
    entityId: shift.id,
    newValue: { cashCounted, expectedCash: balance.expectedCash },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  return { shift: toShiftDto(updated), balance };
}

/**
 * Manager/owner override: force-closes a shift that failed the balance
 * gate. Never silent (§ security rule) — a reason is required and the
 * override, the unresolved cash difference, and the unresolved pending
 * bill count are all written to the audit log alongside the acting
 * manager's id and the timestamp auditService already stamps.
 */
export async function overrideClose(
  shiftId: string,
  input: { cashCounted?: number; reason: string },
  actor: ShiftActor,
  ctx: RequestContext
) {
  const shift = await findShiftOrThrow(shiftId);
  if (shift.status === "CLOSED") {
    throw AppError.conflict("This shift is already closed");
  }

  const counted = input.cashCounted ?? null;
  const balance = await balanceFor(shift, counted);

  const updated = await prisma.cashierShift.update({
    where: { id: shift.id },
    data: {
      status: "CLOSED",
      closedAt: new Date(),
      cashCounted: counted,
      cashDifference: counted !== null ? Number(balance.cashDifference) : null,
      closedById: actor.id,
      isOverride: true,
      overrideReason: input.reason,
      overrideById: actor.id,
      overrideAt: new Date(),
    },
    include: shiftInclude,
  });

  await recordAuditLog({
    userId: actor.id,
    action: "SHIFT_CLOSED_OVERRIDE",
    entityType: "CashierShift",
    entityId: shift.id,
    newValue: {
      reason: input.reason,
      cashierId: shift.cashierId,
      shiftNumber: shift.shiftNumber,
      unresolvedCashDifference: balance.cashDifference,
      unresolvedPendingBills: balance.pendingBills.length,
      unresolvedInvalidPayments: balance.invalidPaymentsCount,
    },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  return { shift: toShiftDto(updated), balance };
}

export async function getReport(shiftId: string, actor: ShiftActor): Promise<ShiftReportDto> {
  const shift = await findShiftOrThrow(shiftId);
  assertOwnShiftOrManager(shift, actor);
  if (shift.status !== "CLOSED") {
    throw AppError.conflict("The shift must be closed and balanced before the final report can be printed");
  }

  const totals = await computeTotals(shift);
  return {
    shift: toShiftDto(shift),
    status: shift.isOverride ? "OVERRIDDEN" : "BALANCED",
    cashSales: totals.cashSales.toFixed(2),
    mpesaPaybill: totals.mpesaPaybill.toFixed(2),
    mpesaSendMoney: totals.mpesaSendMoney.toFixed(2),
    mpesaPochi: totals.mpesaPochi.toFixed(2),
    cardSales: totals.cardSales.toFixed(2),
    totalSales: totals.totalSales.toFixed(2),
    paidOrders: totals.paidOrders,
    cancelledOrders: totals.cancelledOrders,
    discountsTotal: totals.discountsTotal.toFixed(2),
    pendingBillsCount: totals.pendingBills.length,
  };
}

/** Prints the final report on the restaurant's physical printer (§ one-printer architecture — RECEIPT-or-ALL, same as receipts). */
export async function printReport(shiftId: string, actor: ShiftActor, ctx: RequestContext) {
  const report = await getReport(shiftId, actor);

  const printResult = await printShiftReportTicket(report);
  const shift = await prisma.cashierShift.update({
    where: { id: shiftId },
    data: printResult.success ? { reportPrintedAt: new Date() } : { reportPrintFailedAt: new Date() },
    include: shiftInclude,
  });

  await recordAuditLog({
    userId: actor.id,
    action: printResult.success ? "SHIFT_REPORT_PRINTED" : "SHIFT_REPORT_PRINT_FAILED",
    entityType: "CashierShift",
    entityId: shiftId,
    newValue: printResult.success ? undefined : { reason: printResult.reason },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  return { shift: toShiftDto(shift), report, printResult };
}
