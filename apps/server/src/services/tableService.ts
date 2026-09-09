import { prisma } from "../lib/prisma.js";
import { AppError } from "../lib/AppError.js";
import * as tableRepository from "../repositories/tableRepository.js";
import { findAllTables, findTableById } from "../repositories/tableRepository.js";
import { toTableDto } from "./mappers.js";
import { recordAuditLog } from "./auditService.js";
import { aggregateSessionLines } from "./receiptLines.js";
import { printBillTicket } from "../printing/PrinterService.js";
import type { RequestContext } from "./authService.js";
import type { CreateTableInput, UpdateTableInput } from "@bit-bladi/validation";
import { hasPermission } from "@bit-bladi/types";
import type { Role } from "@bit-bladi/types";

export async function listTables() {
  const tables = await findAllTables();
  return tables.map(toTableDto);
}

export async function listTablesForManagement() {
  const tables = await tableRepository.findAllTablesForManagement();
  return tables.map(toTableDto);
}

export async function getTable(id: string) {
  const table = await findTableById(id);
  if (!table) {
    throw AppError.notFound("Table not found");
  }
  return toTableDto(table);
}

export async function createTable(input: CreateTableInput, actorId: string, ctx: RequestContext) {
  const existing = await tableRepository.findTableByNumber(input.number);
  if (existing) {
    throw AppError.conflict(`Table ${input.number} already exists`);
  }

  const table = await tableRepository.createTable(input);

  await recordAuditLog({
    userId: actorId,
    action: "TABLE_CREATED",
    entityType: "RestaurantTable",
    entityId: table.id,
    newValue: input,
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  return toTableDto(table);
}

/**
 * "Removing" a table is always a deactivation (isActive: false), never a
 * delete — a table can have real order/session/bill history attached, and
 * hard-deleting it would corrupt that (§ financial records are never
 * simply deleted). A currently-occupied table can't be removed, so an
 * active session/order is never silently orphaned.
 */
export async function updateTable(id: string, input: UpdateTableInput, actorId: string, ctx: RequestContext) {
  const existing = await findTableById(id);
  if (!existing) {
    throw AppError.notFound("Table not found");
  }
  if (input.isActive === false && existing.status === "OCCUPIED") {
    throw AppError.conflict("Cannot remove a table that is currently occupied");
  }

  const updated = await tableRepository.updateTable(id, input);

  await recordAuditLog({
    userId: actorId,
    action:
      input.isActive === false ? "TABLE_REMOVED" : input.isActive === true ? "TABLE_RESTORED" : "TABLE_UPDATED",
    entityType: "RestaurantTable",
    entityId: id,
    oldValue: { capacity: existing.capacity, notes: existing.notes, isActive: existing.isActive },
    newValue: input,
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  return toTableDto(updated);
}

/**
 * The waiter's pre-payment bill (§11). The first print is silent; any print
 * after that is a reprint and requires the caller to pass `reprint: true` —
 * without it, this rejects with BILL_ALREADY_PRINTED so the frontend can
 * show a confirmation dialog before actually reprinting. This also means a
 * double-click without confirmation can't silently duplicate the print.
 * Marking the print and streaming the PDF happen in one call so there's no
 * window where the PDF can be re-fetched without the tracking firing.
 *
 * `session.billPrintedAt !== null` (not the caller-supplied `reprint` flag)
 * is the sole authority on whether this is really a reprint — the flag is
 * just the client's way of saying "yes, I've seen the confirmation dialog."
 * That's also why a reprint requires BILL_REPRINT permission (product
 * decision, 2026-09-08: waiter/cashier can never reprint, only owner/
 * manager, always with a reason) checked *here*, against the server's own
 * session state, rather than only via route-level requireRole — a route
 * middleware can't know in advance whether a given request is a first
 * print (broader roles) or a reprint (manager-only) since both hit the
 * same endpoint.
 */
/**
 * Prints the waiter's pre-payment bill directly to the configured printer
 * (§ product decision 2026-09-09 — no more generate-a-PDF-for-preview step;
 * press the button once, same as a KOT). billPrintedAt is still set eagerly
 * before the print attempt, exactly as before this change, so the
 * concurrency-safety this comment always had (a second concurrent
 * non-reprint request can't slip past the BILL_ALREADY_PRINTED gate while
 * one is still in flight) is untouched. What's new is billPrintFailedAt/
 * Reason, which record whether that physical attempt actually reached the
 * printer — an honest-fail signal the old PDF path never had a way to
 * express (a browser can always render a PDF; a thermal printer can be
 * off, out of paper, or unplugged). A failed attempt does not throw: the
 * business fact (bill printed / reprinted, table session state) already
 * happened and stands regardless of whether the paper came out, matching
 * every other printer* call site in this app.
 */
export async function printBill(
  tableId: string,
  actor: { id: string; role: Role },
  reprint: boolean,
  reason: string | undefined,
  ctx: RequestContext
) {
  const table = await prisma.restaurantTable.findUnique({ where: { id: tableId } });
  if (!table) {
    throw AppError.notFound("Table not found");
  }

  const session = await prisma.tableSession.findFirst({
    where: { tableId, closedAt: null },
    include: {
      orders: {
        where: { status: { notIn: ["CANCELLED", "VOIDED"] } },
        include: { items: true },
        orderBy: { createdAt: "asc" },
      },
    },
  });
  if (!session) {
    throw AppError.notFound("This table has no open session");
  }
  if (session.orders.length === 0) {
    throw AppError.conflict("No orders have been sent for this table yet");
  }

  const isReprint = session.billPrintedAt !== null;
  if (isReprint) {
    if (!hasPermission(actor.role, "BILL_REPRINT")) {
      throw AppError.forbidden("Bill reprinting is restricted to managers.");
    }
    if (!reprint) {
      throw new AppError(409, "BILL_ALREADY_PRINTED", "Bill already printed. Do you want to print it again?");
    }
    if (!reason || reason.trim().length < 3) {
      throw AppError.badRequest("Please provide a reason for reprinting the bill.");
    }
  }

  const actorRecord = await prisma.user.findUnique({ where: { id: actor.id } });
  const total = session.orders.reduce((sum, order) => sum + Number(order.total), 0);

  await prisma.tableSession.update({
    where: { id: session.id },
    data: isReprint
      ? { billReprintCount: { increment: 1 } }
      : { billPrintedAt: new Date(), billPrintedById: actor.id },
  });

  await recordAuditLog({
    userId: actor.id,
    action: isReprint ? "BILL_REPRINTED" : "BILL_PRINTED",
    entityType: "TableSession",
    entityId: session.id,
    newValue: isReprint ? { reason, reprintCount: session.billReprintCount + 1 } : undefined,
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  const printResult = await printBillTicket({
    tableNumber: table.number,
    waiterName: actorRecord?.name ?? "-",
    printedAt: new Date(),
    lines: aggregateSessionLines(session.orders),
    total: total.toString(),
  });

  await prisma.tableSession.update({
    where: { id: session.id },
    data: printResult.success
      ? { billPrintFailedAt: null, billPrintFailReason: null }
      : { billPrintFailedAt: new Date(), billPrintFailReason: printResult.reason ?? "Unknown printer error" },
  });

  const updatedTable = await findTableById(tableId);
  return { success: printResult.success, reason: printResult.reason ?? null, table: toTableDto(updatedTable!) };
}
