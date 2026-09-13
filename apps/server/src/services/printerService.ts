import { prisma } from "../lib/prisma.js";
import { AppError } from "../lib/AppError.js";
import { recordAuditLog } from "./auditService.js";
import { toPrinterDto } from "./mappers.js";
import { printTestTicket } from "../printing/PrinterService.js";
import type { CreatePrinterInput, UpdatePrinterInput } from "@bit-bladi/validation";
import type { RequestContext } from "./authService.js";

export async function listPrinters() {
  const printers = await prisma.printer.findMany({ orderBy: { createdAt: "asc" } });
  return printers.map(toPrinterDto);
}

/**
 * One-printer-mode default: a fresh restaurant has no printer configured
 * until a manager sets one up here. type defaults to "ALL" (see
 * schema.prisma's Printer comment) so this single destination immediately
 * serves both KOT and RECEIPT jobs — no extra printer-type UI needed for
 * the common case.
 */
export async function createPrinter(input: CreatePrinterInput, actorId: string, ctx: RequestContext) {
  const printer = await prisma.printer.create({ data: input });

  await recordAuditLog({
    userId: actorId,
    action: "PRINTER_CREATED",
    entityType: "Printer",
    entityId: printer.id,
    newValue: input,
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  return toPrinterDto(printer);
}

export async function updatePrinter(
  id: string,
  input: UpdatePrinterInput,
  actorId: string,
  ctx: RequestContext
) {
  const existing = await prisma.printer.findUnique({ where: { id } });
  if (!existing) {
    throw AppError.notFound("Printer not found");
  }

  const updated = await prisma.printer.update({ where: { id }, data: input });

  await recordAuditLog({
    userId: actorId,
    action: "PRINTER_UPDATED",
    entityType: "Printer",
    entityId: id,
    oldValue: {
      name: existing.name,
      type: existing.type,
      connectionType: existing.connectionType,
      ip: existing.ip,
      port: existing.port,
      windowsPrinterName: existing.windowsPrinterName,
      isEnabled: existing.isEnabled,
    },
    newValue: input,
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  return toPrinterDto(updated);
}


/**
 * Removes a printer permanently. Nothing references a Printer row — print
 * jobs are fire-and-forget and record their outcome on the document, not
 * against the printer — so unlike every catalog model in this schema there
 * is no history to preserve and a real delete is safe.
 *
 * Deactivating (PATCH isEnabled: false) is still the gentler option and is
 * what the screen offers first: a deactivated printer is skipped by every
 * routing chain but keeps its settings for when it comes back.
 */
export async function deletePrinter(id: string, actorId: string, ctx: RequestContext) {
  const existing = await prisma.printer.findUnique({ where: { id } });
  if (!existing) {
    throw AppError.notFound("Printer not found");
  }

  await prisma.printer.delete({ where: { id } });

  await recordAuditLog({
    userId: actorId,
    action: "PRINTER_DELETED",
    entityType: "Printer",
    entityId: id,
    oldValue: toPrinterDto(existing),
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });
}

/**
 * Sends a short test ticket to ONE named printer, bypassing the routing
 * chains entirely — the point is to prove that this specific machine is
 * reachable and prints, which is exactly what a manager needs after wiring
 * a new one up or changing a role.
 *
 * Honest failure like every other print path: an unreachable printer says
 * so rather than reporting success.
 */
export async function testPrint(id: string, actorId: string, ctx: RequestContext) {
  const printer = await prisma.printer.findUnique({ where: { id } });
  if (!printer) {
    throw AppError.notFound("Printer not found");
  }
  if (!printer.isEnabled) {
    throw AppError.conflict("This printer is deactivated — reactivate it before testing");
  }

  const result = await printTestTicket(printer);

  await recordAuditLog({
    userId: actorId,
    action: "PRINTER_TEST_PRINTED",
    entityType: "Printer",
    entityId: id,
    newValue: {
      printer: printer.name,
      type: printer.type,
      connectionType: printer.connectionType,
      printed: result.success,
      failureReason: result.success ? null : (result.reason ?? null),
    },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  return { printed: result.success, failureReason: result.success ? null : (result.reason ?? null) };
}
