import { prisma } from "../lib/prisma.js";
import { AppError } from "../lib/AppError.js";
import { recordAuditLog } from "./auditService.js";
import { toPrinterDto } from "./mappers.js";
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
