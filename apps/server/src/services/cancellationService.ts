import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { isSqlite } from "../lib/env.js";
import { withSerializableRetry } from "../lib/serializableRetry.js";
import { AppError } from "../lib/AppError.js";
import * as cancellationRepository from "../repositories/cancellationRepository.js";
import { recordAuditLog } from "./auditService.js";
import { notifyStockChanged, reverseSaleDeduction } from "./inventoryService.js";
import { emitBroadcast } from "../websocket/realtime.js";
import { findOpenBillIdForOrder, recomputeBillTotal } from "./billService.js";
import { toCancellationRequestDto, toTableDto } from "./mappers.js";
import { findTableById } from "../repositories/tableRepository.js";
import type { RequestCancellationInput } from "@bit-bladi/validation";
import type { RequestContext } from "./authService.js";

const NON_CANCELLABLE_STATUSES = ["PAID", "CANCELLED", "VOIDED", "CANCEL_REQUESTED"];

/**
 * What the permanent audit trail records about a cancelled order (§ audit
 * trail): which order and bill, which table, whose table it was, and how
 * much it was worth — read after the fact so it reflects the final state.
 */
async function cancellationAuditContext(orderId: string) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: {
      waiter: true,
      tableSession: { include: { table: true } },
      billOrders: { include: { bill: true } },
    },
  });
  if (!order) return {};
  return {
    orderNumber: order.orderNumber,
    billNumber: order.billOrders[0]?.bill.billNumber ?? null,
    tableNumber: order.tableSession.table.number,
    waiter: order.waiter.name,
    amount: order.total.toString(),
  };
}

/**
 * A cancellation can leave a table session with nothing left to serve or
 * bill — every order in it CANCELLED/VOIDED — which otherwise has no way
 * to ever close: a zero-total bill can't be "paid" (recordPayment rejects
 * both a zero amount and a positive one, since balance is already <= 0),
 * so without this the table would stay OCCUPIED forever. Mirrors the
 * "paying it off closes the session" rule Bill.tableSessionId's comment
 * describes, for the cancellation-only case.
 */
async function freeTableIfSessionFullyResolved(orderId: string, actorId: string, ctx: RequestContext) {
  const order = await prisma.order.findUniqueOrThrow({
    where: { id: orderId },
    select: { tableSessionId: true },
  });

  const remaining = await prisma.order.count({
    where: { tableSessionId: order.tableSessionId, status: { notIn: ["CANCELLED", "VOIDED"] } },
  });
  if (remaining > 0) return;

  const session = await prisma.tableSession.findUniqueOrThrow({
    where: { id: order.tableSessionId },
  });
  if (session.closedAt) return;

  await prisma.tableSession.update({ where: { id: session.id }, data: { closedAt: new Date() } });
  // Closing the session is what actually resolves a fully-cancelled order;
  // the status flip only means anything for a real table. The ONLINE
  // pseudo-table is never OCCUPIED and may still be carrying other live
  // orders, so it is left exactly as it was.
  const table = await prisma.restaurantTable.findUniqueOrThrow({ where: { id: session.tableId } });
  if (table.kind === "DINE_IN") {
    await prisma.restaurantTable.update({ where: { id: table.id }, data: { status: "AVAILABLE" } });
  }

  await recordAuditLog({
    userId: actorId,
    action: "TABLE_SESSION_CLOSED",
    entityType: "TableSession",
    entityId: session.id,
    newValue: { reason: "All orders cancelled or voided" },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  // A bill may already have been opened against this session while its
  // order was still active (e.g. a cashier opened the bill screen before
  // the cancellation happened). Its total is now 0 with nothing left to
  // charge — recordPayment refuses both a zero and a positive amount once
  // balance <= 0, so left OPEN this bill could never be paid off, and it
  // would keep showing up as a real "pending bill" nobody can resolve
  // (§ cashier balancing). Void it instead of leaving it stuck.
  const openBill = await prisma.bill.findFirst({ where: { tableSessionId: session.id, status: "OPEN" } });
  if (openBill) {
    await prisma.bill.update({ where: { id: openBill.id }, data: { status: "VOIDED" } });
    await recordAuditLog({
      userId: actorId,
      action: "BILL_VOIDED",
      entityType: "Bill",
      entityId: openBill.id,
      newValue: { reason: "All orders on this bill were cancelled — nothing was owed" },
      ip: ctx.ip,
      userAgent: ctx.userAgent,
    });
  }

  const fullTable = await findTableById(table.id);
  emitBroadcast("table.updated", toTableDto(fullTable!));
}

/**
 * Cancellation is manager-side only (product decision, 2026-09-03) — only
 * a MANAGER/OWNER can even call this (see ROLE_PERMISSIONS.REQUEST_CANCELLATION),
 * so there's no one else left to "approve" it: the request is created and
 * immediately auto-approved in the same call, cancelling the order in one
 * click instead of the old two-step waiter-requests/manager-approves dance.
 * Both audit events are still recorded for the same trail §17/§21 ask for.
 *
 * The status check and the create+update used to be two separate steps (a
 * plain read, then an array-form `$transaction`) — two managers cancelling
 * the same order at the same instant could both pass the read seeing
 * "SUBMITTED", then both proceed to create a CancellationRequest, leaving a
 * duplicate row in the audit trail even though the order itself only ends
 * up CANCELLED once. Folded into one Serializable transaction (no-op on
 * SQLite, which already serializes writes globally) that re-checks the
 * order's status right before writing, matching every other "two actors
 * race for one row" flow in this codebase (§ Phase 5 gap-rectification,
 * 2026-09-07) — one request wins, the other gets a clean 409.
 */
export async function requestCancellation(
  orderId: string,
  input: RequestCancellationInput,
  requesterId: string,
  ctx: RequestContext
) {
  const now = new Date();
  const requestResult = await withSerializableRetry(() => prisma.$transaction(
    async (tx) => {
      const order = await tx.order.findUnique({ where: { id: orderId } });
      if (!order) {
        throw AppError.notFound("Order not found");
      }
      if (NON_CANCELLABLE_STATUSES.includes(order.status)) {
        throw AppError.conflict(`Order is already ${order.status.toLowerCase().replace("_", " ")}`);
      }

      const existingPending = await tx.cancellationRequest.findFirst({
        where: { orderId, status: "PENDING" },
      });
      if (existingPending) {
        throw AppError.conflict("A cancellation request is already pending for this order");
      }

      const created = await tx.cancellationRequest.create({
        data: {
          orderId,
          requestedById: requesterId,
          reason: input.reason,
          previousStatus: order.status,
          status: "APPROVED",
          approvedById: requesterId,
          decidedAt: now,
        },
      });
      await tx.order.update({ where: { id: orderId }, data: { status: "CANCELLED" } });
      // The dish isn't being served after all, so whatever its submission
      // took off the shelf goes back — in this same transaction, and only
      // once (reverseSaleDeduction refuses to run twice for one order).
      const restoredItemIds = await reverseSaleDeduction(tx, orderId, requesterId);
      return { created, restoredItemIds };
    },
    isSqlite ? undefined : { isolationLevel: "Serializable" }
  ));

  const { created: request, restoredItemIds } = requestResult;

  const billId = await findOpenBillIdForOrder(orderId);
  if (billId) {
    await recomputeBillTotal(billId);
  }
  await freeTableIfSessionFullyResolved(orderId, requesterId, ctx);

  const auditCtx = await cancellationAuditContext(orderId);
  await recordAuditLog({
    userId: requesterId,
    action: "ORDER_CANCEL_REQUESTED",
    entityType: "Order",
    entityId: orderId,
    newValue: { ...auditCtx, reason: input.reason },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });
  await recordAuditLog({
    userId: requesterId,
    action: "ORDER_CANCEL_APPROVED",
    entityType: "Order",
    entityId: orderId,
    newValue: { ...auditCtx, reason: input.reason, decision: "APPROVED" },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  const full = await cancellationRepository.findCancellationById(request.id);
  const dto = toCancellationRequestDto(full!);
  emitBroadcast("cancellation.approved", dto);
  if (restoredItemIds.length > 0) {
    notifyStockChanged(restoredItemIds);
  }
  return dto;
}

export async function listPending() {
  const requests = await cancellationRepository.findPendingRequests();
  return requests.map(toCancellationRequestDto);
}

export async function listAll() {
  const requests = await cancellationRepository.findAllCancellations();
  return requests.map(toCancellationRequestDto);
}

export async function approve(id: string, managerId: string, ctx: RequestContext) {
  const request = await cancellationRepository.findCancellationById(id);
  if (!request) {
    throw AppError.notFound("Cancellation request not found");
  }
  if (request.status !== "PENDING") {
    throw AppError.conflict("This request has already been decided");
  }

  // Guard against a concurrent approve/reject on the same still-PENDING
  // request racing this one: the WHERE also requires status: "PENDING", so
  // if another decision won first this update matches zero rows and Prisma
  // throws P2025, which we turn into the same conflict error the check
  // above would have thrown had it run a moment later.
  //
  // Interactive (not array) form since 2026-09-10 purely so the stock
  // reversal can run in the same transaction as the status change — the
  // two writes and the race guard behave exactly as they did before.
  let restoredItemIds: string[] = [];
  try {
    restoredItemIds = await prisma.$transaction(async (tx) => {
      await tx.cancellationRequest.update({
        where: { id, status: "PENDING" },
        data: { status: "APPROVED", approvedById: managerId, decidedAt: new Date() },
      });
      await tx.order.update({ where: { id: request.orderId }, data: { status: "CANCELLED" } });
      return reverseSaleDeduction(tx, request.orderId, managerId);
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2025") {
      throw AppError.conflict("This request has already been decided");
    }
    throw err;
  }

  const billId = await findOpenBillIdForOrder(request.orderId);
  if (billId) {
    await recomputeBillTotal(billId);
  }
  await freeTableIfSessionFullyResolved(request.orderId, managerId, ctx);

  await recordAuditLog({
    userId: managerId,
    action: "ORDER_CANCEL_APPROVED",
    entityType: "Order",
    entityId: request.orderId,
    newValue: { ...(await cancellationAuditContext(request.orderId)), reason: request.reason, decision: "APPROVED" },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  const updated = await cancellationRepository.findCancellationById(id);
  const dto = toCancellationRequestDto(updated!);
  emitBroadcast("cancellation.approved", dto);
  if (restoredItemIds.length > 0) {
    notifyStockChanged(restoredItemIds);
  }
  return dto;
}

export async function reject(id: string, managerId: string, ctx: RequestContext) {
  const request = await cancellationRepository.findCancellationById(id);
  if (!request) {
    throw AppError.notFound("Cancellation request not found");
  }
  if (request.status !== "PENDING") {
    throw AppError.conflict("This request has already been decided");
  }

  // Restore whatever status the order actually had before the request (it
  // may have been PREPARING or READY, not just SUBMITTED) — a rejected
  // request must not regress kitchen/cashier progress. Same race guard as
  // approve() above: the WHERE requires status: "PENDING", so a concurrent
  // decision that already won throws P2025 instead of double-deciding.
  try {
    await prisma.$transaction([
      prisma.cancellationRequest.update({
        where: { id, status: "PENDING" },
        data: { status: "REJECTED", approvedById: managerId, decidedAt: new Date() },
      }),
      prisma.order.update({ where: { id: request.orderId }, data: { status: request.previousStatus } }),
    ]);
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2025") {
      throw AppError.conflict("This request has already been decided");
    }
    throw err;
  }

  await recordAuditLog({
    userId: managerId,
    action: "ORDER_CANCEL_REJECTED",
    entityType: "Order",
    entityId: request.orderId,
    newValue: { ...(await cancellationAuditContext(request.orderId)), reason: request.reason, decision: "REJECTED" },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  const updated = await cancellationRepository.findCancellationById(id);
  const dto = toCancellationRequestDto(updated!);
  emitBroadcast("cancellation.rejected", dto);
  return dto;
}
