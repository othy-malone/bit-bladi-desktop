import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { isSqlite } from "../lib/env.js";
import { withSerializableRetry } from "../lib/serializableRetry.js";
import { AppError } from "../lib/AppError.js";
import * as businessDayRepository from "../repositories/businessDayRepository.js";
import { recordAuditLog } from "./auditService.js";
import { printShiftReportTicket } from "../printing/PrinterService.js";
import { PAYMENT_RAILS, railForPayment, type PaymentRail } from "../domain/paymentRails.js";
import { netPaymentAmount } from "../domain/paymentMath.js";
import {
  originalWaiter,
  toReconciliationTransactionRow,
  toShiftDto,
  transactionPaymentInclude,
  type TransactionPayment,
} from "./mappers.js";
import * as discrepancyService from "./discrepancyService.js";
import type { RequestContext } from "./authService.js";
import type {
  MethodReconciliationRow,
  PaymentDiscrepancyDto,
  PendingBillRow,
  ReconciliationTransactionRow,
  ShiftBalanceDto,
  ShiftReportDto,
} from "@bit-bladi/types";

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

interface RailTotals {
  rail: PaymentRail;
  /** What the POS recorded on this rail. */
  gross: number;
  /** Completed refunds handed back out of this rail during the shift. */
  refunds: number;
  transactions: ReconciliationTransactionRow[];
}

/**
 * A shift's financial activity is everything this cashier rang up between
 * openedAt and closedAt-or-now — scoped by the existing Payment/Bill
 * cashierId columns rather than a new FK (§ design decision: no schema
 * duplication). Shared by the live balance preview, the close attempt, and
 * the final report, so all three always agree on the numbers.
 *
 * Refunds this cashier completed during the shift come back out of the rail
 * the original payment was on — the money physically left the drawer (or
 * went back over M-Pesa/card), so the expected figure has to drop with it.
 */
async function computeTotals(shift: { cashierId: string; openedAt: Date; closedAt: Date | null; openingCash: Prisma.Decimal }) {
  const windowEnd = shift.closedAt ?? new Date();

  const payments = (await prisma.payment.findMany({
    where: {
      cashierId: shift.cashierId,
      createdAt: { gte: shift.openedAt, lte: windowEnd },
      voidedAt: null,
    },
    include: transactionPaymentInclude,
    orderBy: { createdAt: "asc" },
  })) as TransactionPayment[];

  const completedRefunds = await prisma.refundRequest.findMany({
    where: {
      status: "COMPLETED",
      completedById: shift.cashierId,
      completedAt: { gte: shift.openedAt, lte: windowEnd },
    },
    include: { payment: { include: { method: true } } },
  });

  const rails = new Map<PaymentRail["key"], RailTotals>(
    PAYMENT_RAILS.map((rail) => [rail.key, { rail, gross: 0, refunds: 0, transactions: [] }])
  );
  // Payment.amount is what the customer TENDERED; change handed back came
  // out of the same drawer. What the rail actually kept is amount − change
  // (netPaymentAmount) — counting the tendered figure would show a cashier
  // short by exactly the change they correctly gave.
  const kept = netPaymentAmount;
  for (const payment of payments) {
    const rail = railForPayment(payment.method.code, payment.channel);
    if (!rail) continue;
    const totals = rails.get(rail.key)!;
    totals.gross += kept(payment);
    totals.transactions.push(toReconciliationTransactionRow(payment));
  }
  for (const refund of completedRefunds) {
    const rail = railForPayment(refund.payment.method.code, refund.payment.channel);
    if (rail) rails.get(rail.key)!.refunds += Number(refund.amount);
  }

  const cashSales = rails.get("CASH")!.gross;
  const cardSales = rails.get("CARD")!.gross;
  const mpesaPaybill = rails.get("MPESA_PAYBILL")!.gross;
  const mpesaSendMoney = rails.get("MPESA_SEND_MONEY")!.gross;
  const mpesaPochi = rails.get("MPESA_POCHI")!.gross;
  // M-Pesa taken at the counter for an online order. Already inside
  // mpesaTotal below — it is an ordinary MPESA payment — and broken out
  // here so the report's M-Pesa lines still add up to it. Without this
  // line the report would be short by exactly this amount with nothing
  // to account for the gap.
  const mpesaOnline = rails.get("MPESA_ONLINE")!.gross;
  const mpesaPayments = payments.filter((p) => p.method.code === "MPESA");
  const mpesaTotal = mpesaPayments.reduce((sum, p) => sum + kept(p), 0);

  // Online orders the customer had already paid for on the platform. The
  // loop above skipped them (railForPayment returns null for ONLINE) —
  // deliberately, so they can never move expectedCash or make any rail
  // look short. They are still sales this cashier rang up, so they are
  // counted here and shown on the report as their own line.
  const onlineSales = payments
    .filter((p) => p.method.code === "ONLINE")
    .reduce((sum, p) => sum + kept(p), 0);

  const totalSales = cashSales + mpesaTotal + cardSales + onlineSales;
  const refundsTotal = completedRefunds.reduce((sum, r) => sum + Number(r.amount), 0);
  const expectedCash = Number(shift.openingCash) + cashSales - rails.get("CASH")!.refunds;

  // Defense in depth: the record-payment schema already refuses to create
  // an M-Pesa payment with no reference, so this should never find rows —
  // it exists to satisfy the "no incomplete/invalid payments" gate honestly
  // rather than assuming the invariant always held.
  const invalidPayments = mpesaPayments.filter((p) => !p.reference || p.reference.trim() === "");

  const pendingBillRows = await prisma.bill.findMany({
    where: { cashierId: shift.cashierId, status: "OPEN" },
    include: {
      payments: { include: { cashier: true } },
      tableSession: { include: { table: true } },
      orders: { include: { order: { include: { waiter: true } } } },
    },
    orderBy: { createdAt: "asc" },
  });

  const pendingBills: PendingBillRow[] = pendingBillRows.map((bill) => {
    const livePayments = bill.payments.filter((p) => !p.voidedAt);
    const amountPaid = livePayments.reduce((sum, p) => sum + kept(p), 0);
    return {
      billId: bill.id,
      billNumber: bill.billNumber,
      orderNumbers: bill.orders.map((bo) => bo.order.orderNumber),
      tableNumber: bill.tableSession.table.number,
      waiterName: originalWaiter(bill.orders)?.name ?? null,
      total: bill.total.toString(),
      amountPaid: amountPaid.toString(),
      balance: Math.max(0, Number(bill.total) - amountPaid).toFixed(2),
      recordedByNames: [...new Set(livePayments.map((p) => p.cashier.name))],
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
    mpesaOnline,
    mpesaTotal,
    cardSales,
    onlineSales,
    totalSales,
    refundsTotal,
    rails,
    invalidPaymentsCount: invalidPayments.length,
    pendingBills,
    paidOrders,
    cancelledOrders,
    discountsTotal,
  };
}

/** Actual amounts entered at close, per rail. Null means "not counted yet". */
export interface ShiftActuals {
  cashCounted: number | null;
  mpesaPaybillCounted?: number | null;
  mpesaSendMoneyCounted?: number | null;
  mpesaPochiCounted?: number | null;
  mpesaOnlineCounted?: number | null;
  cardCounted?: number | null;
}

function actualFor(key: PaymentRail["key"], actuals: ShiftActuals): number | null {
  switch (key) {
    case "CASH":
      return actuals.cashCounted;
    case "MPESA_PAYBILL":
      return actuals.mpesaPaybillCounted ?? null;
    case "MPESA_SEND_MONEY":
      return actuals.mpesaSendMoneyCounted ?? null;
    case "MPESA_POCHI":
      return actuals.mpesaPochiCounted ?? null;
    case "MPESA_ONLINE":
      return actuals.mpesaOnlineCounted ?? null;
    case "CARD":
      return actuals.cardCounted ?? null;
  }
}

/**
 * Expected vs actual for every payment rail, not just cash — the POS knows
 * what it took on each, and reconciliation is only meaningful once someone
 * says what actually arrived (§ M-Pesa reconciliation). A rail carrying
 * nothing and counted as nothing is balanced; a rail with money on it and
 * no count is simply "not counted yet" rather than a discrepancy.
 *
 * The expected figure is never adjusted to match the count: a mismatch
 * stays a mismatch, and every payment behind it is listed so it can be
 * traced line by line.
 */
function buildReconciliation(
  totals: Awaited<ReturnType<typeof computeTotals>>,
  actuals: ShiftActuals
): MethodReconciliationRow[] {
  return PAYMENT_RAILS.map((rail) => {
    const railTotals = totals.rails.get(rail.key)!;
    const expected = rail.key === "CASH" ? totals.expectedCash : railTotals.gross - railTotals.refunds;
    const actual = actualFor(rail.key, actuals);
    const difference = actual !== null ? actual - expected : null;
    return {
      key: rail.key,
      label: rail.label,
      expected: expected.toFixed(2),
      actual: actual !== null ? actual.toFixed(2) : null,
      difference: difference !== null ? difference.toFixed(2) : null,
      // A rail nobody took money on needs no count to be considered settled.
      isBalanced: difference !== null ? Math.abs(difference) < 0.005 : Math.abs(expected) < 0.005,
      refunds: railTotals.refunds.toFixed(2),
      transactions: railTotals.transactions,
    };
  });
}

async function balanceFor(
  shift: Awaited<ReturnType<typeof findShiftOrThrow>>,
  actuals: ShiftActuals
): Promise<ShiftBalanceDto> {
  const totals = await computeTotals(shift);
  const cashCounted = actuals.cashCounted;
  const isCashBalanced = cashCounted !== null && Math.abs(cashCounted - totals.expectedCash) < 0.005;
  const cashDifference = cashCounted !== null ? cashCounted - totals.expectedCash : null;
  const reconciliation = buildReconciliation(totals, actuals);
  const openDiscrepancies = await discrepancyService.openForShift(shift.id);
  const managerReviewRequired = openDiscrepancies.filter((d: PaymentDiscrepancyDto) => d.accountability === "UNASSIGNED");
  const outstandingBills = totals.pendingBills.filter((b) => b.paymentStatus === "PARTIALLY_PAID");
  const missingBills = totals.pendingBills.filter((b) => b.paymentStatus === "NOT_CONFIRMED");

  const blockReasons: string[] = [];
  if (cashCounted === null) {
    blockReasons.push("Cash has not been counted yet");
  } else if (!isCashBalanced) {
    blockReasons.push(`Cash difference of KES ${cashDifference!.toFixed(2)} must be resolved`);
  }
  // Every non-cash rail that actually took money has to be reconciled too.
  for (const rail of reconciliation) {
    if (rail.key === "CASH") continue;
    if (Math.abs(Number(rail.expected)) < 0.005 && rail.actual === null) continue;
    if (rail.actual === null) {
      blockReasons.push(`${rail.label} actual received has not been entered`);
    } else if (!rail.isBalanced) {
      blockReasons.push(`${rail.label} differs by KES ${rail.difference} and must be resolved`);
    }
  }
  if (outstandingBills.length > 0) {
    const owing = outstandingBills.reduce((sum, b) => sum + Number(b.balance), 0);
    blockReasons.push(
      `${outstandingBills.length} outstanding bill(s) are only part-paid — KES ${owing.toFixed(2)} still owing`
    );
  }
  if (missingBills.length > 0) {
    blockReasons.push(`${missingBills.length} bill(s) are still pending payment with nothing recorded (missing)`);
  }
  if (totals.invalidPaymentsCount > 0) {
    blockReasons.push(`${totals.invalidPaymentsCount} payment(s) have a missing or invalid reference`);
  }
  // An unresolved discrepancy can never be hidden by closing the shift.
  if (openDiscrepancies.length > 0) {
    blockReasons.push(
      managerReviewRequired.length > 0
        ? `${openDiscrepancies.length} unresolved discrepancy(ies) — ${managerReviewRequired.length} need manager review`
        : `${openDiscrepancies.length} unresolved discrepancy(ies) must be resolved`
    );
  }

  return {
    expectedCash: totals.expectedCash.toFixed(2),
    cashCounted: cashCounted !== null ? cashCounted.toFixed(2) : null,
    cashDifference: cashDifference !== null ? cashDifference.toFixed(2) : null,
    isCashBalanced,
    reconciliation,
    pendingBills: totals.pendingBills,
    outstandingBills,
    missingBills,
    invalidPaymentsCount: totals.invalidPaymentsCount,
    refundsTotal: totals.refundsTotal.toFixed(2),
    openDiscrepancies,
    managerReviewRequired,
    canCloseOrPrint: blockReasons.length === 0,
    blockReasons,
  };
}

/** Whatever has already been saved on the shift row, as the actuals baseline. */
function storedActuals(shift: Awaited<ReturnType<typeof findShiftOrThrow>>): ShiftActuals {
  const num = (v: Prisma.Decimal | null) => (v !== null ? Number(v) : null);
  return {
    cashCounted: num(shift.cashCounted),
    mpesaPaybillCounted: num(shift.mpesaPaybillCounted),
    mpesaSendMoneyCounted: num(shift.mpesaSendMoneyCounted),
    mpesaPochiCounted: num(shift.mpesaPochiCounted),
    mpesaOnlineCounted: num(shift.mpesaOnlineCounted),
    cardCounted: num(shift.cardCounted),
  };
}

/** Only the counts someone actually typed — an omitted field must never wipe an earlier count. */
function enteredActuals(input: Partial<ShiftActuals>): Partial<ShiftActuals> {
  const out: Partial<ShiftActuals> = {};
  for (const key of ["cashCounted", "mpesaPaybillCounted", "mpesaSendMoneyCounted", "mpesaPochiCounted", "mpesaOnlineCounted", "cardCounted"] as const) {
    if (input[key] !== undefined && input[key] !== null) out[key] = input[key];
  }
  return out;
}

/** The counted figures as stored on the shift row (null = not counted). */
function countColumns(actuals: ShiftActuals) {
  return {
    cashCounted: actuals.cashCounted,
    mpesaPaybillCounted: actuals.mpesaPaybillCounted ?? null,
    mpesaSendMoneyCounted: actuals.mpesaSendMoneyCounted ?? null,
    mpesaPochiCounted: actuals.mpesaPochiCounted ?? null,
    mpesaOnlineCounted: actuals.mpesaOnlineCounted ?? null,
    cardCounted: actuals.cardCounted ?? null,
  };
}

export async function getBalance(shiftId: string, actor: ShiftActor, entered: Partial<ShiftActuals> = {}) {
  const shift = await findShiftOrThrow(shiftId);
  assertOwnShiftOrManager(shift, actor);
  return balanceFor(shift, { ...storedActuals(shift), ...enteredActuals(entered) });
}

export async function getPendingBills(shiftId: string, actor: ShiftActor) {
  const shift = await findShiftOrThrow(shiftId);
  assertOwnShiftOrManager(shift, actor);
  const totals = await computeTotals(shift);
  return totals.pendingBills;
}

/**
 * Normal close: the cashier reports what they counted on every rail, the
 * backend checks it against §CRITICAL — every rail balanced, no
 * outstanding or missing bills, no invalid payments, no open discrepancy.
 * Any failure leaves the shift OPEN and rejects with the reasons (this is
 * the actual enforcement point; the frontend disabling the button is UX
 * only, same convention as requireAuth/requireRole elsewhere).
 *
 * A blocked attempt still saves what was counted and audits it: those are
 * real facts about the drawer and the statements at that moment, and a
 * later manager override must not lose them (it reconciles against them).
 */
export async function close(
  shiftId: string,
  input: { cashCounted: number } & Partial<Omit<ShiftActuals, "cashCounted">>,
  actor: ShiftActor,
  ctx: RequestContext
) {
  const shift = await findShiftOrThrow(shiftId);
  assertOwnShiftOrManager(shift, actor);
  if (shift.status === "CLOSED") {
    throw AppError.conflict("This shift is already closed");
  }

  const actuals: ShiftActuals = { ...storedActuals(shift), ...enteredActuals(input) };
  const balance = await balanceFor(shift, actuals);
  if (!balance.canCloseOrPrint) {
    await prisma.cashierShift.update({ where: { id: shift.id }, data: countColumns(actuals) });
    await recordAuditLog({
      userId: actor.id,
      action: "SHIFT_CLOSE_BLOCKED",
      entityType: "CashierShift",
      entityId: shift.id,
      newValue: {
        shiftNumber: shift.shiftNumber,
        reconciliation: balance.reconciliation.map((r) => ({
          rail: r.label,
          expected: r.expected,
          actual: r.actual,
          difference: r.difference,
        })),
        blockReasons: balance.blockReasons,
      },
      ip: ctx.ip,
      userAgent: ctx.userAgent,
    });
    throw AppError.conflict(balance.blockReasons.join("; "));
  }

  const updated = await prisma.cashierShift.update({
    where: { id: shift.id },
    data: {
      status: "CLOSED",
      closedAt: new Date(),
      ...countColumns(actuals),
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
    newValue: {
      cashCounted: input.cashCounted,
      expectedCash: balance.expectedCash,
      reconciliation: balance.reconciliation.map((r) => ({ rail: r.label, expected: r.expected, actual: r.actual })),
    },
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
 *
 * Forcing the close must never make a money problem disappear with it:
 * every rail that didn't balance and every bill still owing becomes a
 * permanent, reviewable discrepancy on this shift.
 */
export async function overrideClose(
  shiftId: string,
  input: Partial<ShiftActuals> & { reason: string },
  actor: ShiftActor,
  ctx: RequestContext
) {
  const shift = await findShiftOrThrow(shiftId);
  if (shift.status === "CLOSED") {
    throw AppError.conflict("This shift is already closed");
  }

  const actuals: ShiftActuals = { ...storedActuals(shift), ...enteredActuals(input) };
  const balance = await balanceFor(shift, actuals);

  const updated = await prisma.cashierShift.update({
    where: { id: shift.id },
    data: {
      status: "CLOSED",
      closedAt: new Date(),
      ...countColumns(actuals),
      cashDifference: actuals.cashCounted !== null ? Number(balance.cashDifference) : null,
      closedById: actor.id,
      isOverride: true,
      overrideReason: input.reason,
      overrideById: actor.id,
      overrideAt: new Date(),
    },
    include: shiftInclude,
  });

  // Each counted rail that didn't balance becomes a discrepancy — the
  // override itself behaves exactly as it always has (mandatory reason,
  // audited, closes the shift regardless).
  const alreadyRaised = new Set(
    balance.openDiscrepancies.filter((d) => !d.billId).map((d) => `${d.methodCode}:${d.channel ?? ""}`)
  );
  let raised = 0;
  for (const rail of balance.reconciliation) {
    if (rail.actual === null || rail.isBalanced) continue;
    const def = PAYMENT_RAILS.find((r) => r.key === rail.key)!;
    const channel = def.methodCode === "MPESA" ? def.label : null;
    if (alreadyRaised.has(`${def.methodCode}:${channel ?? ""}`)) continue;
    await discrepancyService.createForShiftMethod(
      prisma,
      {
        shiftId: shift.id,
        cashierId: shift.cashierId,
        methodCode: def.methodCode,
        channel,
        expected: Number(rail.expected),
        actual: Number(rail.actual),
        createdById: actor.id,
      },
      ctx
    );
    raised += 1;
  }

  // Every bill still owing (part-paid or nothing recorded) is carried as a
  // discrepancy — unless one is already open for it.
  const withOpen = await discrepancyService.billIdsWithOpenDiscrepancy(balance.pendingBills.map((b) => b.billId));
  for (const bill of balance.pendingBills) {
    if (withOpen.has(bill.billId)) continue;
    await discrepancyService.createForOutstandingBill(
      prisma,
      { billId: bill.billId, shiftId: shift.id, createdById: actor.id },
      ctx
    );
    raised += 1;
  }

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
      reconciliation: balance.reconciliation.map((r) => ({
        rail: r.label,
        expected: r.expected,
        actual: r.actual,
        difference: r.difference,
      })),
      discrepanciesRaised: raised,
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
  const balance = await balanceFor(shift, storedActuals(shift));
  return {
    shift: toShiftDto(shift),
    status: shift.isOverride ? "OVERRIDDEN" : "BALANCED",
    cashSales: totals.cashSales.toFixed(2),
    mpesaPaybill: totals.mpesaPaybill.toFixed(2),
    mpesaSendMoney: totals.mpesaSendMoney.toFixed(2),
    mpesaPochi: totals.mpesaPochi.toFixed(2),
    mpesaOnline: totals.mpesaOnline.toFixed(2),
    cardSales: totals.cardSales.toFixed(2),
    onlineSales: totals.onlineSales.toFixed(2),
    totalSales: totals.totalSales.toFixed(2),
    paidOrders: totals.paidOrders,
    cancelledOrders: totals.cancelledOrders,
    discountsTotal: totals.discountsTotal.toFixed(2),
    pendingBillsCount: totals.pendingBills.length,
    reconciliation: balance.reconciliation,
    refundsTotal: totals.refundsTotal.toFixed(2),
    openDiscrepanciesCount: balance.openDiscrepancies.length,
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
