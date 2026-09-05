import type { Response } from "express";
import { prisma } from "../lib/prisma.js";
import { AppError } from "../lib/AppError.js";
import * as tableRepository from "../repositories/tableRepository.js";
import { findAllTables, findTableById } from "../repositories/tableRepository.js";
import { toTableDto } from "./mappers.js";
import { recordAuditLog } from "./auditService.js";
import { aggregateSessionLines } from "./receiptLines.js";
import { streamPreBillPdf } from "../printing/PreBillPdf.js";
import type { RequestContext } from "./authService.js";
import type { CreateTableInput, UpdateTableInput } from "@bit-bladi/validation";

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
 */
export async function printBill(
  tableId: string,
  actorId: string,
  reprint: boolean,
  ctx: RequestContext,
  res: Response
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
  if (isReprint && !reprint) {
    throw new AppError(409, "BILL_ALREADY_PRINTED", "Bill already printed. Do you want to print it again?");
  }

  const actor = await prisma.user.findUnique({ where: { id: actorId } });
  const total = session.orders.reduce((sum, order) => sum + Number(order.total), 0);

  await prisma.tableSession.update({
    where: { id: session.id },
    data: isReprint
      ? { billReprintCount: { increment: 1 } }
      : { billPrintedAt: new Date(), billPrintedById: actorId },
  });

  await recordAuditLog({
    userId: actorId,
    action: isReprint ? "BILL_REPRINTED" : "BILL_PRINTED",
    entityType: "TableSession",
    entityId: session.id,
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  streamPreBillPdf(res, {
    tableNumber: table.number,
    waiterName: actor?.name ?? "-",
    printedAt: new Date(),
    lines: aggregateSessionLines(session.orders),
    total: total.toString(),
  });
}
