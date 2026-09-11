import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { isSqlite } from "../lib/env.js";
import { withSerializableRetry } from "../lib/serializableRetry.js";
import { AppError } from "../lib/AppError.js";
import { recordAuditLog } from "./auditService.js";
import { emitToRoles } from "../websocket/realtime.js";
import { originalWaiter, toRefundRequestDto, type RefundWithContext } from "./mappers.js";
import { netPaymentAmount } from "../domain/paymentMath.js";
import type { RequestContext } from "./authService.js";
import type { RequestRefundInput } from "@bit-bladi/validation";
import type { RefundRequestDto, RefundStatus } from "@bit-bladi/types";

const refundInclude = {
  payment: { include: { method: true, cashier: true } },
  bill: {
    include: {
      tableSession: { include: { table: true } },
      orders: { include: { order: { include: { waiter: true } } } },
    },
  },
  requestedBy: true,
  decidedBy: true,
  completedBy: true,
} as const;

/** Everything the permanent audit trail needs about one refund (§ audit trail). */
function auditContext(refund: RefundWithContext) {
  return {
    billNumber: refund.bill.billNumber,
    tableNumber: refund.bill.tableSession.table.number,
    waiter: originalWaiter(refund.bill.orders)?.name ?? null,
    cashier: refund.payment.cashier.name,
    methodCode: refund.payment.method.code,
    channel: refund.payment.channel,
    paymentAmount: netPaymentAmount(refund.payment).toString(),
    amount: refund.amount.toString(),
    reason: refund.reason,
    status: refund.status,
    requestedBy: refund.requestedBy.name,
    decidedBy: refund.decidedBy?.name ?? null,
    decisionReason: refund.decisionReason,
    completedBy: refund.completedBy?.name ?? null,
  };
}

function notify(dto: RefundRequestDto) {
  emitToRoles(["MANAGER", "OWNER", "CASHIER"], "refund.updated", dto);
}

async function findOrThrow(id: string) {
  const refund = (await prisma.refundRequest.findUnique({ where: { id }, include: refundInclude })) as
    | RefundWithContext
    | null;
  if (!refund) {
    throw AppError.notFound("Refund request not found");
  }
  return refund;
}

/**
 * Step 1 — a cashier ASKS. Nothing about the money changes yet. Only a
 * fully PAID bill can be refunded: an unpaid or part-paid bill isn't a
 * refund, it stays pending or a manager cancels it (the existing
 * workflows). The cap is what the business actually kept from this payment
 * (tendered amount less change given) minus anything already asked for.
 */
export async function request(
  input: RequestRefundInput,
  actor: { id: string },
  ctx: RequestContext
): Promise<RefundRequestDto> {
  const created = await withSerializableRetry(() =>
    prisma.$transaction(
      async (tx) => {
        const payment = await tx.payment.findUnique({
          where: { id: input.paymentId },
          include: { bill: true, refunds: true },
        });
        if (!payment) {
          throw AppError.notFound("Payment not found");
        }
        if (payment.voidedAt) {
          throw AppError.conflict("This payment was voided — there is nothing to refund");
        }
        if (payment.bill.status !== "PAID") {
          throw AppError.conflict(
            "Only a fully paid bill can be refunded. An unpaid bill is not a refund — it stays pending, or a manager cancels it."
          );
        }

        // The most that can ever go back is what the payment actually brought in.
        const kept = netPaymentAmount(payment);
        const alreadyAsked = payment.refunds
          .filter((r) => r.status !== "REJECTED")
          .reduce((sum, r) => sum + Number(r.amount), 0);
        const available = kept - alreadyAsked;
        if (input.amount > available + 0.005) {
          throw AppError.badRequest(
            available > 0.005
              ? `At most KES ${available.toFixed(2)} can still be refunded on this payment`
              : "This payment has already been fully refunded or has refunds waiting for a decision"
          );
        }

        return tx.refundRequest.create({
          data: {
            paymentId: payment.id,
            billId: payment.billId,
            amount: input.amount,
            reason: input.reason,
            requestedById: actor.id,
          },
          include: refundInclude,
        });
      },
      isSqlite ? undefined : { isolationLevel: "Serializable" }
    )
  );

  const refund = created as RefundWithContext;
  await recordAuditLog({
    userId: actor.id,
    action: "REFUND_REQUESTED",
    entityType: "RefundRequest",
    entityId: refund.id,
    newValue: auditContext(refund),
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  const dto = toRefundRequestDto(refund);
  notify(dto);
  return dto;
}

export async function list(status?: RefundStatus): Promise<RefundRequestDto[]> {
  const rows = await prisma.refundRequest.findMany({
    where: status ? { status } : undefined,
    include: refundInclude,
    orderBy: { createdAt: "desc" },
    take: 200,
  });
  return rows.map((r) => toRefundRequestDto(r as RefundWithContext));
}

/** Step 2 — a manager APPROVES or REJECTS, always with a reason. A decision is final. */
export async function decide(
  id: string,
  decision: "APPROVED" | "REJECTED",
  decisionReason: string,
  actor: { id: string },
  ctx: RequestContext
): Promise<RefundRequestDto> {
  const existing = await findOrThrow(id);
  if (existing.status !== "PENDING") {
    throw AppError.conflict("This refund request has already been decided");
  }

  let updated: RefundWithContext;
  try {
    updated = (await prisma.refundRequest.update({
      // status: PENDING in the WHERE turns a concurrent second decision into a 409.
      where: { id, status: "PENDING" },
      data: { status: decision, decidedById: actor.id, decidedAt: new Date(), decisionReason },
      include: refundInclude,
    })) as RefundWithContext;
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2025") {
      throw AppError.conflict("This refund request has already been decided");
    }
    throw err;
  }

  await recordAuditLog({
    userId: actor.id,
    action: decision === "APPROVED" ? "REFUND_APPROVED" : "REFUND_REJECTED",
    entityType: "RefundRequest",
    entityId: id,
    oldValue: { status: "PENDING" },
    newValue: auditContext(updated),
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  const dto = toRefundRequestDto(updated);
  notify(dto);
  return dto;
}

/**
 * Step 3 — the money actually goes back, and only for an APPROVED request.
 * The completing person's shift is the one whose drawer/rail it came out of
 * (shiftService nets COMPLETED refunds out of expected), and the business
 * day's cash does the same — the original Payment is never edited.
 */
export async function complete(id: string, actor: { id: string }, ctx: RequestContext): Promise<RefundRequestDto> {
  const existing = await findOrThrow(id);
  if (existing.status === "PENDING") {
    throw AppError.conflict("A manager must approve this refund before it can be completed");
  }
  if (existing.status === "REJECTED") {
    throw AppError.conflict("This refund was rejected by a manager — it can't be completed");
  }
  if (existing.status === "COMPLETED") {
    throw AppError.conflict("This refund has already been completed");
  }

  let updated: RefundWithContext;
  try {
    updated = (await prisma.refundRequest.update({
      where: { id, status: "APPROVED" },
      data: { status: "COMPLETED", completedById: actor.id, completedAt: new Date() },
      include: refundInclude,
    })) as RefundWithContext;
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2025") {
      throw AppError.conflict("This refund has already been completed");
    }
    throw err;
  }

  await recordAuditLog({
    userId: actor.id,
    action: "REFUND_COMPLETED",
    entityType: "RefundRequest",
    entityId: id,
    oldValue: { status: "APPROVED" },
    newValue: auditContext(updated),
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  const dto = toRefundRequestDto(updated);
  notify(dto);
  return dto;
}
