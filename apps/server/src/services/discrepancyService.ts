import type { CashierShift, PaymentDiscrepancy, Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { AppError } from "../lib/AppError.js";
import { recordAuditLog } from "./auditService.js";
import { emitToRoles } from "../websocket/realtime.js";
import { railForDiscrepancy } from "../domain/paymentRails.js";
import { sumNetPayments } from "../domain/paymentMath.js";
import {
  originalWaiter,
  toPaymentDiscrepancyDto,
  toReconciliationTransactionRow,
  transactionPaymentInclude,
  type DiscrepancyWithContext,
  type TransactionPayment,
} from "./mappers.js";
import type { RequestContext } from "./authService.js";
import type {
  AssignDiscrepancyInput,
  CreateDiscrepancyInput,
  ResolveDiscrepancyInput,
} from "@bit-bladi/validation";
import type {
  DiscrepancyAccountability,
  PaymentDiscrepancyDto,
  ReconciliationTransactionRow,
} from "@bit-bladi/types";

export const discrepancyInclude = {
  bill: { include: { tableSession: { include: { table: true } } } },
  shift: true,
  waiter: true,
  cashier: true,
  createdBy: true,
  resolvedBy: true,
  assignedBy: true,
} as const;

type Db = Prisma.TransactionClient | typeof prisma;

/**
 * Which waiter owns a bill. A bill covers one table session, and every
 * order on it was sent by a waiter — the first order's waiter is the one
 * who opened and owns the table. Read through the existing relations so
 * the answer survives forever, including after the cashier's shift ends
 * and a different cashier takes over (§ "never lose the original waiter").
 */
async function waiterForBill(db: Db, billId: string) {
  const bill = await db.bill.findUnique({
    where: { id: billId },
    include: { orders: { include: { order: true } } },
  });
  return originalWaiter(bill?.orders ?? [])?.id ?? null;
}

/** The shift a cashier was running at a given moment — so a discrepancy lands on the shift it belongs to. */
async function shiftAt(db: Db, cashierId: string, at: Date) {
  return db.cashierShift.findFirst({
    where: { cashierId, openedAt: { lte: at }, OR: [{ closedAt: null }, { closedAt: { gte: at } }] },
    orderBy: { openedAt: "desc" },
  });
}

/**
 * The payments behind a discrepancy, line by line: for a bill, that bill's
 * payments; for a shift rail, every payment on that rail during the shift.
 * Read live from the Payment rows — nothing is copied into the discrepancy.
 */
async function affectedTransactionsFor(
  row: PaymentDiscrepancy & { shift: CashierShift | null }
): Promise<ReconciliationTransactionRow[]> {
  if (row.billId) {
    const payments = await prisma.payment.findMany({
      where: { billId: row.billId, voidedAt: null },
      include: transactionPaymentInclude,
      orderBy: { createdAt: "asc" },
    });
    return payments.map((p) => toReconciliationTransactionRow(p as TransactionPayment));
  }
  if (row.shift) {
    const rail = railForDiscrepancy(row.methodCode, row.channel);
    if (!rail) return [];
    const payments = await prisma.payment.findMany({
      where: {
        cashierId: row.shift.cashierId,
        voidedAt: null,
        createdAt: { gte: row.shift.openedAt, lte: row.shift.closedAt ?? new Date() },
        method: { code: rail.methodCode },
        ...(rail.paymentChannel ? { channel: rail.paymentChannel } : {}),
      },
      include: transactionPaymentInclude,
      orderBy: { createdAt: "asc" },
    });
    return payments.map((p) => toReconciliationTransactionRow(p as TransactionPayment));
  }
  return [];
}

async function toDto(row: DiscrepancyWithContext): Promise<PaymentDiscrepancyDto> {
  return toPaymentDiscrepancyDto(row, await affectedTransactionsFor(row));
}

function notifyManagers(discrepancyId: string) {
  emitToRoles(["MANAGER", "OWNER"], "accountability.updated", { discrepancyId });
}

/** Everything the permanent audit trail needs about one discrepancy (§ audit trail). */
function auditContext(row: DiscrepancyWithContext) {
  return {
    billNumber: row.bill?.billNumber ?? null,
    tableNumber: row.bill?.tableSession.table.number ?? null,
    shiftNumber: row.shift?.shiftNumber ?? null,
    waiter: row.waiter?.name ?? null,
    cashier: row.cashier?.name ?? null,
    methodCode: row.methodCode,
    channel: row.channel,
    expected: row.expectedAmount.toString(),
    actual: row.actualAmount.toString(),
    difference: row.difference.toString(),
    accountability: row.accountability,
    reason: row.reason,
  };
}

async function recordRaised(created: DiscrepancyWithContext, actorId: string, ctx: RequestContext | null) {
  await recordAuditLog({
    userId: actorId,
    action: "DISCREPANCY_RAISED",
    entityType: "PaymentDiscrepancy",
    entityId: created.id,
    newValue: auditContext(created),
    ip: ctx?.ip,
    userAgent: ctx?.userAgent,
  });
  notifyManagers(created.id);
}

/**
 * A manager recording that a specific bill came up short — typically money
 * a waiter collected that never reached the till. Creates a record beside
 * the bill; it never edits the Bill or its Payments, so the financial
 * history stays exactly as it was recorded.
 *
 * Amounts default to the bill's own records — what it owes and what was
 * actually recorded against it — so nothing is invented. A manager only
 * types figures when the real world differs from the POS.
 */
export async function createForBill(
  input: CreateDiscrepancyInput,
  actor: { id: string },
  ctx: RequestContext
): Promise<PaymentDiscrepancyDto> {
  const bill = await prisma.bill.findUnique({
    where: { id: input.billId },
    include: { payments: { include: { method: true }, orderBy: { createdAt: "asc" } } },
  });
  if (!bill) {
    throw AppError.notFound("Bill not found");
  }

  const livePayments = bill.payments.filter((p) => !p.voidedAt);
  // Tendered minus change — what the bill actually received.
  const recordedPaid = sumNetPayments(livePayments);
  const expected = input.expectedAmount ?? Number(bill.total);
  const actual = input.actualAmount ?? recordedPaid;
  const difference = actual - expected;
  if (Math.abs(difference) < 0.005) {
    throw AppError.badRequest("Expected and actual are the same — there is no discrepancy to record");
  }

  const waiterId = await waiterForBill(prisma, bill.id);
  if (input.accountability === "WAITER" && !waiterId) {
    throw AppError.badRequest("No waiter is linked to this bill, so it can't be assigned to a waiter");
  }

  // The cashier side of the story is whoever actually took money on this
  // bill (most recent live payment). If nothing was ever paid there is no
  // cashier to name — unless the manager explicitly says it's the cashier's,
  // in which case it's the one who opened the bill at the till.
  const lastPayment = livePayments[livePayments.length - 1];
  const cashierId = lastPayment?.cashierId ?? (input.accountability === "CASHIER" ? bill.cashierId : null);
  const shift = cashierId ? await shiftAt(prisma, cashierId, lastPayment?.createdAt ?? new Date()) : null;

  const created = (await prisma.paymentDiscrepancy.create({
    data: {
      billId: bill.id,
      shiftId: shift?.id ?? null,
      waiterId,
      cashierId,
      methodCode: lastPayment?.method.code ?? "CASH",
      channel: lastPayment?.channel ?? null,
      expectedAmount: expected,
      actualAmount: actual,
      difference,
      accountability: input.accountability,
      reason: input.reason,
      createdById: actor.id,
    },
    include: discrepancyInclude,
  })) as DiscrepancyWithContext;

  await recordRaised(created, actor.id, ctx);
  return toDto(created);
}

/**
 * Raised automatically while force-closing a shift, for one payment rail
 * whose counted total doesn't match what the POS expected.
 *
 * Accountability is decided from evidence, never by default blame: the
 * cash drawer was demonstrably in one cashier's hands for the whole shift,
 * so a cash variance is theirs; money that lands on an M-Pesa paybill or a
 * card terminal passed through nobody's hands, so there is nothing to
 * attribute and it goes to the manager as UNASSIGNED.
 */
export async function createForShiftMethod(
  db: Db,
  args: {
    shiftId: string;
    cashierId: string;
    methodCode: string;
    channel: string | null;
    expected: number;
    actual: number;
    createdById: string;
  },
  ctx: RequestContext | null = null
) {
  const difference = args.actual - args.expected;
  const isCash = args.methodCode === "CASH";
  const accountability: DiscrepancyAccountability = isCash ? "CASHIER" : "UNASSIGNED";
  const label = args.channel ?? args.methodCode;

  const created = (await db.paymentDiscrepancy.create({
    data: {
      shiftId: args.shiftId,
      cashierId: isCash ? args.cashierId : null,
      methodCode: args.methodCode,
      channel: args.channel,
      expectedAmount: args.expected,
      actualAmount: args.actual,
      difference,
      accountability,
      reason: isCash
        ? `Cash counted at shift close did not match expected (${label})`
        : `${label} actual received did not match POS expected — no individual handled this money, manager review required`,
      createdById: args.createdById,
    },
    include: discrepancyInclude,
  })) as DiscrepancyWithContext;

  await recordRaised(created, args.createdById, ctx);
  return created;
}

/**
 * Raised automatically when a shift is force-closed with a bill still not
 * fully paid, so the unpaid amount can never disappear with the shift.
 *
 *  - Part-paid: money was taken at the till but less than the bill — the
 *    cashier who recorded it carries it (CASHIER SHORTAGE).
 *  - Nothing paid: the customer was given the bill but no payment was ever
 *    recorded, and nothing in the records says who collected it — so it is
 *    UNASSIGNED (manager review), with the original waiter kept on record.
 */
export async function createForOutstandingBill(
  db: Db,
  args: { billId: string; shiftId: string; createdById: string },
  ctx: RequestContext | null = null
) {
  const bill = await db.bill.findUniqueOrThrow({
    where: { id: args.billId },
    include: {
      tableSession: { include: { table: true } },
      payments: { include: { method: true }, orderBy: { createdAt: "asc" } },
      orders: { include: { order: true } },
    },
  });
  const livePayments = bill.payments.filter((p) => !p.voidedAt);
  const paid = sumNetPayments(livePayments);
  const total = Number(bill.total);
  const lastPayment = livePayments[livePayments.length - 1];
  const hasPaid = paid > 0;
  const tableNumber = bill.tableSession.table.number;

  const created = (await db.paymentDiscrepancy.create({
    data: {
      billId: bill.id,
      shiftId: args.shiftId,
      waiterId: originalWaiter(bill.orders)?.id ?? null,
      cashierId: hasPaid ? lastPayment!.cashierId : null,
      methodCode: lastPayment?.method.code ?? "CASH",
      channel: lastPayment?.channel ?? null,
      expectedAmount: total,
      actualAmount: paid,
      difference: paid - total,
      accountability: hasPaid ? "CASHIER" : "UNASSIGNED",
      reason: hasPaid
        ? `Bill #${bill.billNumber} (table ${tableNumber}): the cashier recorded KES ${paid.toFixed(2)} of KES ${total.toFixed(2)} and the shift was force-closed with the balance still owing`
        : `Bill #${bill.billNumber} (table ${tableNumber}) was printed for the customer but no payment was ever recorded before the shift was force-closed — the records don't show who collected it`,
      createdById: args.createdById,
    },
    include: discrepancyInclude,
  })) as DiscrepancyWithContext;

  await recordRaised(created, args.createdById, ctx);
  return created;
}

export interface DiscrepancyFilters {
  status?: "OPEN" | "RESOLVED";
  waiterId?: string;
  shiftId?: string;
  accountability?: DiscrepancyAccountability;
}

export async function list(filters: DiscrepancyFilters): Promise<PaymentDiscrepancyDto[]> {
  const rows = await prisma.paymentDiscrepancy.findMany({
    where: {
      status: filters.status,
      waiterId: filters.waiterId,
      shiftId: filters.shiftId,
      accountability: filters.accountability,
    },
    include: discrepancyInclude,
    orderBy: [{ status: "asc" }, { createdAt: "desc" }],
  });
  return Promise.all(rows.map((r) => toDto(r as DiscrepancyWithContext)));
}

/**
 * A staff member's own accountability view — everything recorded against
 * them as the waiter or as the cashier. Read-only by design: they can see
 * what they are carrying, and only a manager can resolve or reassign it.
 */
export async function listForUser(userId: string): Promise<PaymentDiscrepancyDto[]> {
  const rows = await prisma.paymentDiscrepancy.findMany({
    where: { OR: [{ waiterId: userId }, { cashierId: userId }] },
    include: discrepancyInclude,
    orderBy: [{ status: "asc" }, { createdAt: "desc" }],
  });
  return Promise.all(rows.map((r) => toDto(r as DiscrepancyWithContext)));
}

async function findOpenOrThrow(id: string) {
  const existing = (await prisma.paymentDiscrepancy.findUnique({
    where: { id },
    include: discrepancyInclude,
  })) as DiscrepancyWithContext | null;
  if (!existing) {
    throw AppError.notFound("Discrepancy not found");
  }
  if (existing.status === "RESOLVED") {
    throw AppError.conflict("This discrepancy has already been resolved");
  }
  return existing;
}

/**
 * Who a newly-chosen accountability points at. Waiter must already be on
 * record (the bill's original waiter). A cashier can be filled in from the
 * shift (whose drawer it was) or the bill (who opened it at the till).
 */
function personFor(existing: DiscrepancyWithContext, accountability: DiscrepancyAccountability) {
  if (accountability === "WAITER" && !existing.waiterId) {
    throw AppError.badRequest("No waiter is linked to this record, so it can't be assigned to a waiter");
  }
  if (accountability === "CASHIER" && !existing.cashierId) {
    const cashierId = existing.shift?.cashierId ?? existing.bill?.cashierId ?? null;
    if (!cashierId) {
      throw AppError.badRequest("No cashier is linked to this record, so it can't be assigned to a cashier");
    }
    return { cashierId };
  }
  return {};
}

/**
 * Assigns (or reassigns) who carries an OPEN discrepancy without resolving
 * it — typically turning a MANAGER REVIEW REQUIRED into a named person once
 * the manager has asked around. The reason is mandatory, and the previous
 * assignment is kept in the audit log.
 */
export async function assign(
  id: string,
  input: AssignDiscrepancyInput,
  actor: { id: string },
  ctx: RequestContext
): Promise<PaymentDiscrepancyDto> {
  const existing = await findOpenOrThrow(id);
  if (existing.accountability === input.accountability) {
    throw AppError.badRequest(`This is already assigned to ${input.accountability}`);
  }
  const person = personFor(existing, input.accountability);

  const updated = (await prisma.paymentDiscrepancy.update({
    where: { id, status: "OPEN" },
    data: {
      accountability: input.accountability,
      assignedById: actor.id,
      assignedAt: new Date(),
      assignmentReason: input.reason,
      ...person,
    },
    include: discrepancyInclude,
  })) as DiscrepancyWithContext;

  await recordAuditLog({
    userId: actor.id,
    action: "DISCREPANCY_ASSIGNED",
    entityType: "PaymentDiscrepancy",
    entityId: id,
    oldValue: { accountability: existing.accountability, cashier: existing.cashier?.name ?? null },
    newValue: { ...auditContext(updated), assignmentReason: input.reason },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });
  notifyManagers(id);
  return toDto(updated);
}

/** Manager decision. The reason is mandatory and the record is never deleted. */
export async function resolve(
  id: string,
  input: ResolveDiscrepancyInput,
  actor: { id: string },
  ctx: RequestContext
): Promise<PaymentDiscrepancyDto> {
  const existing = await findOpenOrThrow(id);
  const finalAccountability = input.accountability ?? existing.accountability;
  const person = input.accountability ? personFor(existing, input.accountability as DiscrepancyAccountability) : {};

  const updated = (await prisma.paymentDiscrepancy.update({
    where: { id, status: "OPEN" },
    data: {
      status: "RESOLVED",
      resolvedById: actor.id,
      resolvedAt: new Date(),
      resolutionReason: input.resolutionReason,
      // Recorded separately from the original call so the trail shows both
      // what was first assumed and what the manager concluded.
      resolvedAccountability: finalAccountability,
      ...person,
    },
    include: discrepancyInclude,
  })) as DiscrepancyWithContext;

  await recordAuditLog({
    userId: actor.id,
    action: "DISCREPANCY_RESOLVED",
    entityType: "PaymentDiscrepancy",
    entityId: id,
    oldValue: {
      accountability: existing.accountability,
      difference: existing.difference.toString(),
      status: existing.status,
    },
    newValue: {
      ...auditContext(updated),
      decision: "RESOLVED",
      resolvedAccountability: updated.resolvedAccountability,
      resolutionReason: input.resolutionReason,
    },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });
  notifyManagers(id);
  return toDto(updated);
}

/** Open discrepancies attached to a shift — used by the close gate. */
export async function openForShift(shiftId: string): Promise<PaymentDiscrepancyDto[]> {
  return list({ shiftId, status: "OPEN" });
}

/** Bills that already carry an OPEN discrepancy — so a forced close never raises the same bill twice. */
export async function billIdsWithOpenDiscrepancy(billIds: string[]): Promise<Set<string>> {
  if (billIds.length === 0) return new Set();
  const rows = await prisma.paymentDiscrepancy.findMany({
    where: { billId: { in: billIds }, status: "OPEN" },
    select: { billId: true },
  });
  return new Set(rows.map((r) => r.billId!).filter(Boolean));
}
