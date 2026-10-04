import { prisma } from "../lib/prisma.js";
import { AppError } from "../lib/AppError.js";
import { isSqlite } from "../lib/env.js";
import { withSerializableRetry } from "../lib/serializableRetry.js";
import * as tableRepository from "../repositories/tableRepository.js";
import { findAllTables, findTableById } from "../repositories/tableRepository.js";
import { toTableDto } from "./mappers.js";
import { recordAuditLog } from "./auditService.js";
import { printBillTicket } from "../printing/PrinterService.js";
import { getBillDocumentForSession } from "./documentService.js";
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
    throw AppError.conflict(
      existing.isActive
        ? `Table ${input.number} already exists`
        : `Table ${input.number} was removed, and its number stays with its past bills. Choose a different number.`
    );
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
 * Removing a table (isActive: false) is permanent: it leaves All tables and
 * the staff floor grid for good and can't be restored (product decision
 * 2026-10-03). The row itself is kept, never deleted, because every past
 * session — and through it every order, bill, payment and receipt — points
 * at it for its table number (§ financial records are never simply
 * deleted). A table that is occupied or still has an open session (open
 * orders/bill) can't be removed, so nothing active is ever orphaned.
 */
export async function updateTable(id: string, input: UpdateTableInput, actorId: string, ctx: RequestContext) {
  const existing = await findTableById(id);
  if (!existing || !existing.isActive) {
    // Removed tables are gone: no restoring and no editing.
    throw AppError.notFound(existing ? `Table ${existing.number} has been removed` : "Table not found");
  }
  // The ONLINE pseudo-table carries every online order; it is not a floor
  // table and can never be removed or edited from table management.
  if (existing.kind !== "DINE_IN") {
    throw AppError.conflict("The online-orders table can't be changed here");
  }
  if (input.isActive === false) {
    const openSessions = await prisma.tableSession.count({ where: { tableId: id, closedAt: null } });
    if (existing.status === "OCCUPIED" || openSessions > 0) {
      throw AppError.conflict(
        `Table ${existing.number} still has an open order or bill. Settle or clear it before removing the table.`
      );
    }
  }

  const updated = await tableRepository.updateTable(id, input);

  await recordAuditLog({
    userId: actorId,
    action: input.isActive === false ? "TABLE_REMOVED" : "TABLE_UPDATED",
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
  // The ONLINE pseudo-table carries many open orders at once — "print this
  // table's bill" has no single answer there, so it is printed by session.
  if (table.kind !== "DINE_IN") {
    throw AppError.badRequest(`${table.number} bills are printed per order, by session`);
  }

  const open = await prisma.tableSession.findFirst({ where: { tableId, closedAt: null }, select: { id: true } });
  if (!open) {
    throw AppError.notFound("This table has no open session");
  }

  const result = await printBillForSession(open.id, actor, reprint, reason, ctx);
  const updatedTable = await findTableById(tableId);
  return { success: result.success, reason: result.reason, table: toTableDto(updatedTable!) };
}

/**
 * The bill print itself, addressed by session — one dine-in table's session
 * or one online order. Every rule above (first print silent, reprint needs
 * BILL_REPRINT plus a reason, Bill # reserved once, honest print-failure
 * tracking) applies identically: an online order's bill is a bill.
 */
export async function printBillForSession(
  tableSessionId: string,
  actor: { id: string; role: Role },
  reprint: boolean,
  reason: string | undefined,
  ctx: RequestContext
) {
  const session = await prisma.tableSession.findUnique({
    where: { id: tableSessionId },
    include: {
      orders: {
        where: { status: { notIn: ["CANCELLED", "VOIDED"] } },
        include: { items: true },
        orderBy: { createdAt: "asc" },
      },
    },
  });
  if (!session || session.closedAt !== null) {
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

  // First print reserves the session's permanent Bill # from the existing
  // "bill_number" counter (unless a cashier already opened the bill, which
  // has its own). Reprints never renumber. Same transaction as marking the
  // bill printed, so the reserved number and the print mark land together.
  //
  // The "already printed?" decision is made again INSIDE the transaction
  // (production hardening L1): two people pressing Print Bill at the same
  // moment used to both pass the check above and both do a "first" print —
  // two paper bills and two BILL_PRINTED entries. Now the first print is a
  // conditional update (only while still unprinted), so the second press
  // gets the normal "already printed" answer and nothing is duplicated.
  const alreadyPrinted = () =>
    new AppError(409, "BILL_ALREADY_PRINTED", "Bill already printed. Do you want to print it again?");
  const billNumber = await withSerializableRetry(() =>
    prisma.$transaction(
      async (tx) => {
        const fresh = await tx.tableSession.findUniqueOrThrow({ where: { id: session.id }, include: { bills: true } });
        if (!isReprint && fresh.billPrintedAt !== null) {
          throw alreadyPrinted();
        }
        const existing = fresh.bills[0]?.billNumber ?? fresh.billNumber;
        const reserved =
          existing ?? (await tx.counter.update({ where: { key: "bill_number" }, data: { value: { increment: 1 } } })).value;
        const keepNumber = fresh.billNumber === null && fresh.bills.length === 0 ? { billNumber: reserved } : {};
        if (isReprint) {
          await tx.tableSession.update({
            where: { id: session.id },
            data: { billReprintCount: { increment: 1 }, ...keepNumber },
          });
        } else {
          const { count } = await tx.tableSession.updateMany({
            where: { id: session.id, billPrintedAt: null },
            data: { billPrintedAt: new Date(), billPrintedById: actor.id, ...keepNumber },
          });
          if (count === 0) {
            throw alreadyPrinted();
          }
        }
        return reserved;
      },
      isSqlite ? undefined : { isolationLevel: "Serializable" }
    )
  );

  await recordAuditLog({
    userId: actor.id,
    action: isReprint ? "BILL_REPRINTED" : "BILL_PRINTED",
    entityType: "TableSession",
    entityId: session.id,
    newValue: isReprint
      ? { reason, reprintCount: session.billReprintCount + 1, billNumber: `B${billNumber}` }
      : { billNumber: `B${billNumber}` },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  // The same BILL document the preview shows: every live order on the
  // table merged into one bill with one total (documentService).
  const printResult = await printBillTicket(await getBillDocumentForSession(session.id));

  await prisma.tableSession.update({
    where: { id: session.id },
    data: printResult.success
      ? { billPrintFailedAt: null, billPrintFailReason: null }
      : { billPrintFailedAt: new Date(), billPrintFailReason: printResult.reason ?? "Unknown printer error" },
  });

  return { success: printResult.success, reason: printResult.reason ?? null };
}
