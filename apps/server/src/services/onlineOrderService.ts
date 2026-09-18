import { prisma } from "../lib/prisma.js";
import { AppError } from "../lib/AppError.js";
import * as tableRepository from "../repositories/tableRepository.js";
import { toOnlineOrderDto, toOnlineOrderSummaryDto } from "./mappers.js";
import { recordAuditLog } from "./auditService.js";
import type { RequestContext } from "./authService.js";
import type { OnlineOrderDetailsInput } from "@bit-bladi/validation";
import type { OnlineOrderDto, OnlineOrderSummaryDto } from "@bit-bladi/types";

/**
 * Online orders (§ Online ordering, 2026-09-18) — manual entry only; there
 * is deliberately no delivery-platform integration.
 *
 * An online order is an ordinary TableSession on the one controlled ONLINE
 * pseudo-table — nothing more. That is the whole point: every rule the rest
 * of the POS already enforces (bill lock, Bill # reservation, the cashier's
 * bill, payments, receipts, discrepancies, shortage accountability, stock
 * deduction) keeps working on it without a single one of them learning that
 * online orders exist.
 *
 * What is genuinely different is only this: the pseudo-table holds MANY open
 * sessions at once, one per order, where a real table holds one. So
 * everything here is addressed by session id, never by table id.
 *
 * An online order is created by sending its first order (orderService
 * .resolveTarget with `orderType: "ONLINE"`), exactly as a dine-in session
 * is — there is deliberately no "open an empty one" call, so an abandoned
 * cart never leaves an empty session behind for the cashier and the
 * pending-bills list to trip over.
 */
export async function listOpenOnlineOrders(): Promise<OnlineOrderSummaryDto[]> {
  const table = await tableRepository.findOrCreateOnlineTable();
  const sessions = await tableRepository.findOpenOnlineSessions(table.id);
  return sessions.map(toOnlineOrderSummaryDto);
}

export async function getOnlineOrder(sessionId: string): Promise<OnlineOrderDto> {
  const session = await tableRepository.findOnlineSession(sessionId);
  if (!session) {
    throw AppError.notFound("Online order not found");
  }
  if (session.table.kind !== "ONLINE") {
    throw AppError.badRequest("That is a dine-in table session, not an online order");
  }
  return toOnlineOrderDto(session);
}

/**
 * Edits the optional customer/delivery details on an existing online order —
 * the rider who turned up after the order was sent, a phone number the
 * customer gave late. Audited like any other change to a live order's
 * paperwork.
 *
 * Deliberately allowed after the bill is printed: the bill lock exists to
 * stop the *money* changing (§ bill lock), and a delivery address is not
 * money. Nothing here can alter what is owed.
 *
 * This REPLACES all five fields rather than merging — the screen always
 * sends the complete set, and a merge would make "clear the rider"
 * impossible to express.
 */
export async function updateOnlineOrderDetails(
  sessionId: string,
  details: OnlineOrderDetailsInput,
  actorId: string,
  ctx: RequestContext
): Promise<OnlineOrderDto> {
  const existing = await tableRepository.findOnlineSession(sessionId);
  if (!existing) {
    throw AppError.notFound("Online order not found");
  }
  if (existing.table.kind !== "ONLINE") {
    throw AppError.badRequest("That is a dine-in table session, not an online order");
  }
  if (existing.closedAt !== null) {
    throw AppError.conflict("This online order has already been settled and closed");
  }

  await prisma.tableSession.update({
    where: { id: sessionId },
    data: {
      customerName: details.customerName ?? null,
      customerPhone: details.customerPhone ?? null,
      deliveryAddress: details.deliveryAddress ?? null,
      riderInfo: details.riderInfo ?? null,
      deliveryNotes: details.deliveryNotes ?? null,
    },
  });

  await recordAuditLog({
    userId: actorId,
    action: "ONLINE_ORDER_DETAILS_UPDATED",
    entityType: "TableSession",
    entityId: sessionId,
    oldValue: {
      customerName: existing.customerName,
      customerPhone: existing.customerPhone,
      deliveryAddress: existing.deliveryAddress,
      riderInfo: existing.riderInfo,
      deliveryNotes: existing.deliveryNotes,
    },
    newValue: details,
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  return getOnlineOrder(sessionId);
}
