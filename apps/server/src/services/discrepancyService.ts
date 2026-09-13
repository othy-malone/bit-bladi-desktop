import type { CashierShift, PaymentDiscrepancy, Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { AppError } from "../lib/AppError.js";
import { recordAuditLog } from "./auditService.js";
import { emitToRoles } from "../websocket/realtime.js";
import { railForDiscrepancy } from "../domain/paymentRails.js";
import { netPaymentAmount, sumNetPayments } from "../domain/paymentMath.js";
import { assertRecoveryFits, computeShortageBalance, stageAfterRecovery } from "../domain/shortageBalance.js";
import * as paymentService from "./paymentService.js";
import { getAccountabilityDocument } from "./documentService.js";
import { printAccountabilityTicket } from "../printing/PrinterService.js";
import {
  deriveAccountabilityBucket,
  originalWaiter,
  shortageAmountOf,
  toPaymentDiscrepancyDto,
  toReconciliationTransactionRow,
  transactionPaymentInclude,
  type DiscrepancyWithContext,
  type TransactionPayment,
} from "./mappers.js";
import type { RequestContext } from "./authService.js";
import type {
  AcknowledgeShortageInput,
  ApproveShortageInput,
  AssignDiscrepancyInput,
  AssignResponsibilityInput,
  CreateDiscrepancyInput,
  RecordPaymentInput,
  RecordRecoveryInput,
  ResolveDiscrepancyInput,
  WriteOffShortageInput,
} from "@bit-bladi/validation";
import type {
  DiscrepancyAccountability,
  PaymentDiscrepancyDto,
  ReconciliationTransactionRow,
  ShortageRecoverySource,
  ShortageStage,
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
  stage?: ShortageStage;
}

export async function list(filters: DiscrepancyFilters): Promise<PaymentDiscrepancyDto[]> {
  const rows = await prisma.paymentDiscrepancy.findMany({
    where: {
      status: filters.status,
      waiterId: filters.waiterId,
      shiftId: filters.shiftId,
      accountability: filters.accountability,
      stage: filters.stage,
    },
    // The fuller include: every list is also an accountability list now,
    // so who owes what travels with the row instead of needing a second
    // request per card.
    include: accountabilityInclude,
    orderBy: [{ status: "asc" }, { createdAt: "desc" }],
  });
  return Promise.all(rows.map((r) => toDto(r as DiscrepancyWithContext)));
}

/**
 * A staff member's own accountability view — everything recorded against
 * them as the waiter, as the cashier, or (since 2026-09-13) as a named
 * responsible person carrying a share of a shortage. That third case is
 * the one that matters now: responsibility is no longer implied by the
 * role you happened to be playing, so a manager or owner assigned a share
 * must be able to see it here too.
 *
 * Read-only by design, with one exception: the person may sign for their
 * own share (acknowledge), which is their acknowledgement, not a decision.
 */
export async function listForUser(userId: string): Promise<PaymentDiscrepancyDto[]> {
  const rows = await prisma.paymentDiscrepancy.findMany({
    where: {
      OR: [{ waiterId: userId }, { cashierId: userId }, { assignments: { some: { userId } } }],
    },
    include: accountabilityInclude,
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


// ── Shortage accountability workflow (2026-09-13) ────────────────────
//
// Layered on top of everything above, not replacing it. A shortage keeps
// its `status` (OPEN until settled) and its `accountability` bucket — both
// still read by the shift-close gate, /my-accountability and the headline.
// What is new is `stage`, and responsibility recorded as *people and
// amounts* in ShortageAssignment instead of a single role.
//
// The path a case walks:
//   AWAITING_REVIEW → review() → AWAITING_RESPONSIBILITY
//                   → assignResponsibility() → AWAITING_SIGNATURE
//                   → acknowledge() ×N        → AWAITING_APPROVAL
//                   → approve()               → POSTED
// Recovery and write-off (the stages after POSTED) come next.

/** Assignments with the people attached — everything the DTO and the rules need. */
const assignmentInclude = { user: true, assignedBy: true, acknowledgedBy: true } as const;

/** discrepancyInclude plus the accountability rows. Used by every path below. */
// The payment's voided flag travels with every recovery: a customer
// settlement that was later voided is money that went back out again, and
// must stop counting as recovered (see liveRecoveries).
const recoveryInclude = { paidByUser: true, receivedBy: true, payment: { select: { voidedAt: true } } } as const;
const writeOffInclude = { authorizedBy: true } as const;

// Every read of a shortage carries its whole ledger. It used to carry only
// the assignments, with recoveries and write-offs added on a separate
// "full" include used by GET /:id — which meant the LIST endpoints, and so
// the manager's screen and every staff member's own view, computed their
// balances from an empty ledger and showed the full amount still
// outstanding after money had already come back. The two includes are now
// one; there is no cheaper variant to reach for by mistake.
const accountabilityInclude = {
  ...discrepancyInclude,
  reviewedBy: true,
  postedBy: true,
  assignments: { include: assignmentInclude, orderBy: { assignedAt: "asc" } },
  recoveries: { include: recoveryInclude, orderBy: { createdAt: "asc" } },
  writeOffs: { include: writeOffInclude, orderBy: { createdAt: "asc" } },
} as const;

async function findForAccountability(id: string): Promise<DiscrepancyWithContext> {
  const row = (await prisma.paymentDiscrepancy.findUnique({
    where: { id },
    include: accountabilityInclude,
  })) as DiscrepancyWithContext | null;
  if (!row) {
    throw AppError.notFound("Shortage not found");
  }
  return row;
}

/** Money to 2dp — shares of an odd amount must not leave floating-point dust behind. */
const money = (n: number) => Math.round(n * 100) / 100;

/**
 * Where a case stands, computed from its own rows rather than stored
 * independently — so the stage can never drift from the assignments it
 * describes. Only the stages up to POSTED are decided here; once a case is
 * posted its stage is driven by recovery and write-off instead, and is
 * left alone.
 */
function stageFor(row: {
  stage: string;
  reviewedAt: Date | null;
  postedAt: Date | null;
  assignments?: { acknowledgedAt: Date | null }[];
}): ShortageStage {
  if (row.postedAt) return row.stage as ShortageStage;
  const assignments = row.assignments ?? [];
  if (assignments.length === 0) return row.reviewedAt ? "AWAITING_RESPONSIBILITY" : "AWAITING_REVIEW";
  return assignments.every((a) => a.acknowledgedAt !== null) ? "AWAITING_APPROVAL" : "AWAITING_SIGNATURE";
}

/** Audit detail shared by every accountability action. */
function accountabilityAudit(row: DiscrepancyWithContext) {
  const assignments = row.assignments ?? [];
  return {
    ...auditContext(row),
    stage: row.stage,
    shortageAmount: shortageAmountOf(row).toString(),
    assignedTotal: assignments.reduce((sum, a) => sum + Number(a.amount), 0).toString(),
    responsible: assignments.map((a) => ({
      name: a.user.name,
      role: a.user.role,
      amount: a.amount.toString(),
      signed: a.acknowledgedAt !== null,
    })),
  };
}

/**
 * Re-derives stage and the legacy accountability bucket together, in one
 * write, so the two can never disagree about the same set of assignments.
 * Every mutation below finishes by calling this.
 */
async function syncDerivedFields(id: string): Promise<DiscrepancyWithContext> {
  const row = await findForAccountability(id);
  const assignments = row.assignments ?? [];
  const stage = stageFor(row);
  // Only derive the bucket once somebody has actually been named. With no
  // assignments the derivation returns UNASSIGNED, which would silently
  // erase an attribution the shortage was CREATED with — a cash variance
  // raised against the cashier at shift close, say, reset to "nobody" the
  // moment a manager pressed "Mark reviewed".
  const bucket = assignments.length > 0 ? deriveAccountabilityBucket(assignments) : row.accountability;
  if (stage === row.stage && bucket === row.accountability) return row;
  return (await prisma.paymentDiscrepancy.update({
    where: { id },
    data: { stage, accountability: bucket },
    include: accountabilityInclude,
  })) as DiscrepancyWithContext;
}

/**
 * A manager confirming the shortage is real and worth pursuing, before
 * anyone is named. Its own step on purpose: "nobody has looked at this"
 * and "looked at, owner not yet decided" are different things to a manager
 * working through a queue.
 */
export async function review(
  id: string,
  actor: { id: string },
  ctx: RequestContext
): Promise<PaymentDiscrepancyDto> {
  const existing = await findForAccountability(id);
  if (existing.status === "RESOLVED") {
    throw AppError.conflict("This shortage has already been resolved");
  }
  if (existing.reviewedAt) {
    throw AppError.conflict(`Already reviewed by ${existing.reviewedBy?.name ?? "a manager"}`);
  }
  if (shortageAmountOf(existing) <= 0) {
    throw AppError.badRequest("This is an overage, not a shortage — there is nothing to hold anyone to");
  }

  await prisma.paymentDiscrepancy.update({
    where: { id },
    data: { reviewedById: actor.id, reviewedAt: new Date() },
  });
  const updated = await syncDerivedFields(id);

  await recordAuditLog({
    userId: actor.id,
    action: "SHORTAGE_REVIEWED",
    entityType: "PaymentDiscrepancy",
    entityId: id,
    newValue: accountabilityAudit(updated),
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });
  notifyManagers(id);
  return toDto(updated);
}

/**
 * Names who carries the shortage, as people and amounts. Replaces the
 * whole set: the manager's screen is the truth, and sending the full list
 * avoids any partial-update state to reconcile (same shape as the menu
 * recipe editor).
 *
 * The responsible person is never assumed to be the waiter. Any active
 * user may be named — waiter, cashier, manager, owner — and more than one
 * person may share it.
 *
 * Amounts may total *less* than the shortage: a manager who can only
 * account for part of it must be able to say so, leaving the remainder
 * visibly outstanding rather than quietly absorbed or auto-written-off.
 * They may never total more.
 */
export async function assignResponsibility(
  id: string,
  input: AssignResponsibilityInput,
  actor: { id: string },
  ctx: RequestContext
): Promise<PaymentDiscrepancyDto> {
  const existing = await findForAccountability(id);
  if (existing.status === "RESOLVED") {
    throw AppError.conflict("This shortage has already been resolved");
  }
  if (existing.postedAt) {
    throw AppError.conflict(
      "This accountability has been posted — who owes what is fixed. Reverse the posting before reassigning."
    );
  }

  const shortage = shortageAmountOf(existing);
  if (shortage <= 0) {
    throw AppError.badRequest("This is an overage, not a shortage — there is nothing to assign");
  }

  const total = money(input.assignments.reduce((sum, a) => sum + a.amount, 0));
  if (total > shortage) {
    throw AppError.badRequest(
      `That assigns KES ${total} against a KES ${shortage} shortage. The total held against people can never exceed the shortage itself.`
    );
  }

  // Only people who actually work here, and only active ones — a
  // deactivated account can't sign a form or be asked for the money. An
  // existing assignment on someone since deactivated is left alone; this
  // only blocks *newly* naming them.
  const userIds = input.assignments.map((a) => a.userId);
  if (userIds.length > 0) {
    const users = await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true, isActive: true } });
    const byId = new Map(users.map((u) => [u.id, u]));
    const alreadyAssigned = new Set((existing.assignments ?? []).map((a) => a.userId));
    for (const userId of userIds) {
      const user = byId.get(userId);
      if (!user) throw AppError.badRequest("One of those people is not a user of this system");
      if (!user.isActive && !alreadyAssigned.has(userId)) {
        throw AppError.badRequest(`${user.name}'s account is deactivated and cannot be newly assigned a shortage`);
      }
    }
  }

  const previous = (existing.assignments ?? []).map((a) => ({
    name: a.user.name,
    role: a.user.role,
    amount: a.amount.toString(),
  }));

  await prisma.$transaction(async (tx) => {
    // Replaced wholesale. A signature belongs to the amount that was
    // signed for, so changing the set clears the acknowledgements with it
    // — otherwise a manager could raise someone's share after they signed
    // for a smaller one.
    await tx.shortageAssignment.deleteMany({ where: { discrepancyId: id } });
    for (const row of input.assignments) {
      await tx.shortageAssignment.create({
        data: {
          discrepancyId: id,
          userId: row.userId,
          amount: row.amount,
          assignedById: actor.id,
          reason: input.reason,
        },
      });
    }
    // Naming someone implies the manager has looked at it.
    await tx.paymentDiscrepancy.update({
      where: { id },
      data: {
        assignedById: actor.id,
        assignedAt: new Date(),
        assignmentReason: input.reason,
        ...(existing.reviewedAt ? {} : { reviewedById: actor.id, reviewedAt: new Date() }),
      },
    });
  });

  const updated = await syncDerivedFields(id);

  await recordAuditLog({
    userId: actor.id,
    action: previous.length > 0 ? "SHORTAGE_RESPONSIBILITY_CHANGED" : "SHORTAGE_RESPONSIBILITY_ASSIGNED",
    entityType: "PaymentDiscrepancy",
    entityId: id,
    oldValue: { responsible: previous, accountability: existing.accountability, stage: existing.stage },
    newValue: { ...accountabilityAudit(updated), assignmentReason: input.reason },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });
  notifyManagers(id);
  return toDto(updated);
}

/**
 * Records the signature on the printed accountability form. The POS has no
 * electronic signature and deliberately does not invent one: the person
 * signs paper, and this is the record that it came back.
 *
 * Either the named person acknowledges their own share, or a manager marks
 * it received on their behalf — acknowledgedById keeps the two apart, so
 * the trail never claims someone signed in the app when a manager filed
 * their paperwork.
 */
export async function acknowledge(
  id: string,
  input: AcknowledgeShortageInput,
  actor: { id: string; role: string },
  ctx: RequestContext
): Promise<PaymentDiscrepancyDto> {
  const existing = await findForAccountability(id);
  if (existing.status === "RESOLVED") {
    throw AppError.conflict("This shortage has already been resolved");
  }
  if (existing.postedAt) {
    throw AppError.conflict("This accountability has already been posted");
  }

  const targetUserId = input.userId ?? actor.id;
  const isManager = actor.role === "MANAGER" || actor.role === "OWNER";
  if (targetUserId !== actor.id && !isManager) {
    throw AppError.forbidden("You can only sign for your own share of a shortage");
  }

  const assignment = (existing.assignments ?? []).find((a) => a.userId === targetUserId);
  if (!assignment) {
    throw AppError.badRequest(
      targetUserId === actor.id
        ? "You have not been assigned any part of this shortage"
        : "That person has not been assigned any part of this shortage"
    );
  }
  if (assignment.acknowledgedAt) {
    throw AppError.conflict(`${assignment.user.name}'s share is already signed for`);
  }

  await prisma.shortageAssignment.update({
    where: { id: assignment.id },
    data: { acknowledgedAt: new Date(), acknowledgedById: actor.id },
  });
  const updated = await syncDerivedFields(id);

  await recordAuditLog({
    userId: actor.id,
    action: "SHORTAGE_ACKNOWLEDGED",
    entityType: "PaymentDiscrepancy",
    entityId: id,
    newValue: {
      ...accountabilityAudit(updated),
      signedFor: assignment.user.name,
      signedForRole: assignment.user.role,
      amount: assignment.amount.toString(),
      // The distinction that matters in a dispute: did they sign, or did
      // a manager record that their paper form came back?
      recordedBy: targetUserId === actor.id ? "THE PERSON THEMSELVES" : "A MANAGER ON THEIR BEHALF",
    },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });
  notifyManagers(id);
  return toDto(updated);
}

/**
 * Manager approval — the step that posts the accountability and freezes
 * who owes what. Everyone named must have signed first; recovery and
 * write-off then work against the posted set without ever editing it.
 *
 * A partial assignment may be posted. The unassigned remainder stays
 * visible and outstanding; it is never auto-written-off, which is a
 * separate, explicit management decision.
 */
export async function approve(
  id: string,
  input: ApproveShortageInput,
  actor: { id: string },
  ctx: RequestContext
): Promise<PaymentDiscrepancyDto> {
  const existing = await findForAccountability(id);
  if (existing.status === "RESOLVED") {
    throw AppError.conflict("This shortage has already been resolved");
  }
  if (existing.postedAt) {
    throw AppError.conflict(`Already posted by ${existing.postedBy?.name ?? "a manager"}`);
  }

  const assignments = existing.assignments ?? [];
  if (assignments.length === 0) {
    throw AppError.badRequest("Nobody has been made responsible yet — assign responsibility before posting");
  }
  const unsigned = assignments.filter((a) => a.acknowledgedAt === null);
  if (unsigned.length > 0) {
    throw AppError.conflict(
      `Still waiting for ${unsigned.map((a) => a.user.name).join(", ")} to sign the accountability form.`
    );
  }

  const updated = (await prisma.paymentDiscrepancy.update({
    where: { id },
    data: { postedById: actor.id, postedAt: new Date(), stage: "POSTED" },
    include: accountabilityInclude,
  })) as DiscrepancyWithContext;

  await recordAuditLog({
    userId: actor.id,
    action: "SHORTAGE_POSTED",
    entityType: "PaymentDiscrepancy",
    entityId: id,
    oldValue: { stage: existing.stage },
    newValue: {
      ...accountabilityAudit(updated),
      approvalReason: input.reason ?? null,
      // Recorded at posting time because it is the number that has to be
      // chased afterwards, and it must not silently change later.
      unassignedRemainder: Math.max(
        0,
        money(shortageAmountOf(updated) - assignments.reduce((s, a) => s + Number(a.amount), 0))
      ).toString(),
    },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });
  notifyManagers(id);
  return toDto(updated);
}


// ── Recovery and write-off (2026-09-13, commit 2) ────────────────────
//
// The rule this whole section exists to protect: a member of staff
// repaying a loss is NOT a sale. Revenue is computed from Payment rows
// alone (paymentTotals.moneyReceivedByMethod), so a RESPONSIBLE_PERSON
// recovery — which writes only a ShortageRecovery row — cannot reach the
// day's takings, the shift rails, or any report. A CUSTOMER settlement is
// the opposite: it goes through paymentService.recordPayment like any
// other payment and IS revenue, on the day the money arrived, while the
// bill and its orders keep the business day they have always had.


/**
 * What the CUSTOMER still owes on the bill — the existing billing
 * arithmetic, not a second one: the bill's total less what its own
 * non-voided payments actually received (tendered − change, via
 * sumNetPayments). Deliberately independent of anything in the
 * accountability ledger, because a waiter repaying his share does not pay
 * the customer's bill.
 */
async function customerOutstandingFor(billId: string | null): Promise<number | null> {
  if (!billId) return null;
  const bill = await prisma.bill.findUnique({ where: { id: billId }, include: { payments: true } });
  if (!bill) return null;
  const received = sumNetPayments(bill.payments.filter((p) => !p.voidedAt));
  return Math.max(0, money(Number(bill.total) - received));
}

/**
 * Loads a shortage with everything the money rules need, and fills in the
 * live customer-side balance alongside it.
 */
async function findWithLedger(id: string): Promise<DiscrepancyWithContext> {
  const row = (await prisma.paymentDiscrepancy.findUnique({
    where: { id },
    include: accountabilityInclude,
  })) as DiscrepancyWithContext | null;
  if (!row) {
    throw AppError.notFound("Shortage not found");
  }
  row.customerOutstanding = await customerOutstandingFor(row.billId);
  return row;
}

function balanceOf(row: DiscrepancyWithContext) {
  return computeShortageBalance(
    shortageAmountOf(row),
    liveRecoveries(row.recoveries ?? []),
    (row.writeOffs ?? []).map((w) => ({ amount: Number(w.amount) }))
  );
}

/**
 * A shortage's money is what is still actually back in the restaurant's
 * hands. A customer payment that was later voided is not: the void puts
 * the bill back to OPEN and the customer owes it again, so the loss is
 * live once more and somebody is still accountable for it. Dropping those
 * rows here — rather than deleting them — keeps the ledger's history of
 * what happened while stopping it from counting.
 */
function liveRecoveries(
  rows: NonNullable<DiscrepancyWithContext["recoveries"]>
): { amount: number; source: ShortageRecoverySource; paidByUserId: string | null }[] {
  return rows
    .filter((r) => !r.payment?.voidedAt)
    .map((r) => ({
      amount: Number(r.amount),
      source: r.source as ShortageRecoverySource,
      paidByUserId: r.paidByUserId,
    }));
}

/**
 * Moves a posted shortage's stage to match its money, and closes the
 * legacy `status` once nothing is left owing. Before posting, stage is
 * driven by the review/assign/sign path instead and this leaves it alone.
 *
 * Settling is the ONLY thing that sets status = RESOLVED. Assigning
 * responsibility never does — a named, signed, posted shortage is still
 * money the restaurant has not got back.
 */
async function syncAfterMoneyMoved(id: string): Promise<DiscrepancyWithContext> {
  const row = await findWithLedger(id);
  if (!row.postedAt) return row;

  const balance = balanceOf(row);
  const stage = stageAfterRecovery(balance);
  const settled = balance.outstanding <= 0;
  // A shortage a manager has deliberately resolved stays resolved. Their
  // decision, with its reason, is a permanent record and is not something
  // a later payment — or a plain read of this row — may quietly reopen.
  const managerResolved = row.resolvedById !== null;
  const status = managerResolved ? row.status : settled ? "RESOLVED" : "OPEN";
  if (stage === row.stage && status === row.status) return row;
  // Note this runs in both directions: a void that un-recovers a shortage
  // walks it back from RECOVERED/RESOLVED to POSTED/OPEN, so a reversed
  // payment can never leave a loss quietly belonging to nobody.

  await prisma.paymentDiscrepancy.update({
    where: { id },
    data: {
      stage,
      status,
      // Resolving through recovery is not a manager's written decision, so
      // resolutionReason stays null — the ledger says how it was settled.
      ...(settled && !row.resolvedAt ? { resolvedAt: new Date() } : {}),
    },
  });
  return findWithLedger(id);
}

/**
 * Links any payment the customer has already made on the bill since the
 * shortage was raised into the ledger, so the normal "cashier settles the
 * bill at the till" path feeds accountability without anyone having to
 * remember a special screen.
 *
 * Idempotent by construction: ShortageRecovery.paymentId is UNIQUE, so a
 * payment can never be counted against a shortage twice, however many
 * times this runs.
 */
async function linkCustomerPayments(row: DiscrepancyWithContext, actorId: string): Promise<boolean> {
  if (!row.billId) return false;
  const payments = await prisma.payment.findMany({
    where: { billId: row.billId, voidedAt: null, createdAt: { gte: row.createdAt } },
    include: { method: true },
    orderBy: { createdAt: "asc" },
  });
  // Payments already counted against ANY shortage, not just this one.
  // ShortageRecovery.paymentId is globally unique, and one bill can carry
  // two shortages (a forced shift close raises one while a manager raises
  // another) — scoping this to the current row's ledger would make the
  // second one try to claim the same payment and fail with a raw
  // constraint violation.
  const known = new Set(
    (
      await prisma.shortageRecovery.findMany({
        where: { paymentId: { in: payments.map((p) => p.id) } },
        select: { paymentId: true },
      })
    ).map((r) => r.paymentId)
  );

  let linked = false;
  let outstanding = balanceOf(row).outstanding;
  for (const payment of payments) {
    if (known.has(payment.id) || outstanding <= 0) continue;
    // Only what actually arrived, and never more than is still
    // unaccounted for — a customer who overpays does not create a credit
    // against the shortage.
    const received = money(Math.min(netPaymentAmount(payment), outstanding));
    if (received <= 0) continue;
    await prisma.shortageRecovery.create({
      data: {
        discrepancyId: row.id,
        amount: received,
        source: "CUSTOMER",
        methodCode: payment.method.code,
        reference: payment.reference,
        note: "Customer settled the bill",
        paymentId: payment.id,
        receivedById: payment.cashierId,
      },
    });
    await recordAuditLog({
      userId: actorId,
      action: "SHORTAGE_RECOVERY_RECORDED",
      entityType: "PaymentDiscrepancy",
      entityId: row.id,
      newValue: {
        ...auditContext(row),
        source: "CUSTOMER",
        amount: received.toString(),
        methodCode: payment.method.code,
        paymentId: payment.id,
        receivedBy: payment.cashierId,
        note: "Matched from a payment recorded on the bill",
      },
    });
    outstanding = money(outstanding - received);
    linked = true;
  }
  return linked;
}

/**
 * A shortage as the manager screens need it: ledger, balances, and the
 * customer side, with any bill payments made in the meantime picked up
 * first so the figures are never stale.
 */
export async function getWithLedger(id: string, actorId: string): Promise<PaymentDiscrepancyDto> {
  const row = await findWithLedger(id);
  await linkCustomerPayments(row, actorId);
  // Always re-derived on read, not only when a payment was just linked: a
  // payment voided elsewhere changes what is owed here without anything
  // in this service being called, and the stored stage has to follow.
  return toDto(await syncAfterMoneyMoved(id));
}

/**
 * Records money coming back against a posted shortage.
 *
 * RESPONSIBLE_PERSON writes only a ledger row. It creates no Payment,
 * touches no bill, and changes no revenue figure — the customer's bill
 * stays unpaid, permanently and truthfully, because the customer never
 * paid it.
 *
 * CUSTOMER goes through paymentService.recordPayment, the same path the
 * till uses: the bill is settled, a receipt is raised, the table is
 * released, and the money counts as revenue on the day it arrived. The
 * bill and its orders keep the business day they were created on, which is
 * what makes a next-day settlement land correctly on both dates at once.
 */
export async function recordRecovery(
  id: string,
  input: RecordRecoveryInput,
  actor: { id: string },
  ctx: RequestContext
): Promise<PaymentDiscrepancyDto> {
  let existing = await findWithLedger(id);
  // Pick up anything already settled at the till before judging what is left.
  if (await linkCustomerPayments(existing, actor.id)) {
    existing = await syncAfterMoneyMoved(id);
  }

  if (!existing.postedAt) {
    throw AppError.conflict(
      "This accountability has not been posted yet — review it, assign responsibility and approve it first"
    );
  }

  // Checked before the general "does this fit" rule below, so a cashier
  // who tries to take money from a customer who has already settled gets
  // the reason that actually applies to them, rather than a message about
  // the accountability ledger they are not looking at.
  if (input.source === "CUSTOMER") {
    if (!existing.billId) {
      throw AppError.badRequest("This shortage is not attached to a bill, so there is no customer payment to take");
    }
    const owes = (await customerOutstandingFor(existing.billId)) ?? 0;
    if (owes <= 0) {
      throw AppError.conflict(
        "This customer's bill is already fully paid — there is nothing more to collect from them. " +
          "If the shortage is still outstanding it has to be recovered from the people responsible, or written off."
      );
    }
  }

  const balance = balanceOf(existing);
  const assignmentLines = (existing.assignments ?? []).map((a) => ({ userId: a.userId, amount: Number(a.amount) }));
  const recoveryLines = (existing.recoveries ?? []).map((r) => ({
    amount: Number(r.amount),
    source: r.source as ShortageRecoverySource,
    paidByUserId: r.paidByUserId,
  }));
  const writeOffLines = (existing.writeOffs ?? []).map((w) => ({ amount: Number(w.amount) }));

  // The ledger ceiling applies to money recovered FROM STAFF only.
  //
  // A customer settling their bill is bounded by what they owe on that
  // bill, which recordPayment already enforces — not by what is left
  // unaccounted for. Capping them at the accountability figure would be
  // the exact conflation shortageBalance.ts exists to prevent: after the
  // waiter repaid KES 1,000 of a KES 2,500 shortage, the customer coming
  // back to settle their full KES 2,500 bill would be refused because
  // "only KES 1,500 is outstanding" — on a different ledger entirely.
  // Only the part of their payment that covers the remaining loss is
  // recorded as a recovery (see linkCustomerPayments); the rest is simply
  // their bill being paid.
  if (input.source === "RESPONSIBLE_PERSON") {
    const problem = assertRecoveryFits(
      { amount: input.amount, source: input.source, paidByUserId: input.paidByUserId ?? null },
      balance,
      assignmentLines,
      recoveryLines,
      writeOffLines
    );
    if (problem) {
      throw AppError.badRequest(problem);
    }
  }

  if (input.source === "RESPONSIBLE_PERSON") {
    const assignment = (existing.assignments ?? []).find((a) => a.userId === input.paidByUserId);
    if (!assignment) {
      throw AppError.badRequest("That person does not carry any part of this shortage");
    }
    await prisma.shortageRecovery.create({
      data: {
        discrepancyId: id,
        amount: input.amount,
        source: "RESPONSIBLE_PERSON",
        methodCode: input.methodCode,
        reference: input.reference,
        note: input.note,
        paidByUserId: input.paidByUserId,
        receivedById: actor.id,
      },
    });
    const updated = await syncAfterMoneyMoved(id);
    await recordAuditLog({
      userId: actor.id,
      action: "SHORTAGE_RECOVERY_RECORDED",
      entityType: "PaymentDiscrepancy",
      entityId: id,
      newValue: {
        ...accountabilityAudit(updated),
        source: "RESPONSIBLE_PERSON",
        amount: input.amount.toString(),
        methodCode: input.methodCode,
        paidBy: assignment.user.name,
        paidByRole: assignment.user.role,
        receivedBy: actor.id,
        // Stated explicitly because it is the point of the whole design.
        countsAsRevenue: false,
        accountabilityOutstanding: balanceOf(updated).outstanding.toString(),
      },
      ip: ctx.ip,
      userAgent: ctx.userAgent,
    });
    return toDto(updated);
  }

  // CUSTOMER — the ordinary payment path, not a second one. The bill is
  // known to be outstanding: checked above, before the ledger rule.
  const settled = await paymentService.recordPayment(
    {
      billId: existing.billId!,
      methodCode: input.methodCode,
      amount: input.amount,
      channel: input.channel,
      reference: input.reference,
      idempotencyKey: input.idempotencyKey,
    } as RecordPaymentInput,
    actor.id,
    ctx
  );

  // recordPayment has audited the payment itself. This is the
  // accountability side of the same event: linkCustomerPayments picks up
  // the new Payment and writes the ledger row, and the UNIQUE on
  // paymentId makes that safe however many times it runs.
  const afterPayment = await findWithLedger(id);
  await linkCustomerPayments(afterPayment, actor.id);
  const final = await syncAfterMoneyMoved(id);

  await recordAuditLog({
    userId: actor.id,
    action: "SHORTAGE_RECOVERY_RECORDED",
    entityType: "PaymentDiscrepancy",
    entityId: id,
    newValue: {
      ...accountabilityAudit(final),
      source: "CUSTOMER",
      amount: input.amount.toString(),
      methodCode: input.methodCode,
      paymentId: settled.payment?.id ?? null,
      receivedBy: actor.id,
      countsAsRevenue: true,
      // The two dates that must never be conflated.
      originalBusinessDatePreserved: true,
      accountabilityOutstanding: balanceOf(final).outstanding.toString(),
    },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });
  return toDto(final);
}

/**
 * Management accepting part or all of a shortage as a loss.
 *
 * Never automatic. An unassigned remainder, or one simply not collected,
 * stays outstanding until somebody with authority writes it off in an
 * amount, with a reason. The shortage is not deleted or edited — the
 * write-off sits beside it, like every other correction in this system.
 */
export async function writeOff(
  id: string,
  input: WriteOffShortageInput,
  actor: { id: string },
  ctx: RequestContext
): Promise<PaymentDiscrepancyDto> {
  let existing = await findWithLedger(id);
  if (await linkCustomerPayments(existing, actor.id)) {
    existing = await syncAfterMoneyMoved(id);
  }

  if (!existing.postedAt) {
    throw AppError.conflict("This accountability has not been posted yet — there is nothing to write off");
  }
  const balance = balanceOf(existing);
  if (balance.outstanding <= 0) {
    throw AppError.conflict("There is nothing left outstanding on this shortage");
  }
  if (input.amount > balance.outstanding + 0.005) {
    throw AppError.badRequest(
      `Only KES ${balance.outstanding} is still outstanding — a write-off can never be more than that`
    );
  }

  await prisma.shortageWriteOff.create({
    data: { discrepancyId: id, amount: input.amount, reason: input.reason, authorizedById: actor.id },
  });
  const updated = await syncAfterMoneyMoved(id);
  const after = balanceOf(updated);

  await recordAuditLog({
    userId: actor.id,
    action: "SHORTAGE_WRITTEN_OFF",
    entityType: "PaymentDiscrepancy",
    entityId: id,
    oldValue: { stage: existing.stage, outstanding: balance.outstanding.toString() },
    newValue: {
      ...accountabilityAudit(updated),
      writtenOffAmount: input.amount.toString(),
      writeOffReason: input.reason,
      authorizedBy: actor.id,
      accountabilityOutstanding: after.outstanding.toString(),
      fullyWrittenOff: after.outstanding <= 0,
    },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });
  return toDto(updated);
}

/**
 * Prints the SHORTAGE / ACCOUNTABILITY FORM — the cashier's job in this
 * workflow, and the piece of paper the responsible person signs.
 *
 * Printing is recorded but changes nothing about the shortage: it can be
 * printed at any stage and as many times as the meeting needs. The audit
 * entry exists because "who printed the form the person signed" is a
 * question that gets asked when a signature is later disputed.
 *
 * Honest failure, like every other print path here: a missing or
 * unreachable printer reports that it failed rather than pretending.
 */
export async function printAccountabilityForm(
  id: string,
  actor: { id: string },
  ctx: RequestContext
): Promise<{ printed: boolean; failureReason: string | null }> {
  const existing = await findWithLedger(id);
  const document = await getAccountabilityDocument(id);
  const result = await printAccountabilityTicket(document);

  await recordAuditLog({
    userId: actor.id,
    action: "SHORTAGE_FORM_PRINTED",
    entityType: "PaymentDiscrepancy",
    entityId: id,
    newValue: {
      ...accountabilityAudit(existing),
      printed: result.success,
      failureReason: result.success ? null : (result.reason ?? null),
    },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  return { printed: result.success, failureReason: result.success ? null : (result.reason ?? null) };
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
