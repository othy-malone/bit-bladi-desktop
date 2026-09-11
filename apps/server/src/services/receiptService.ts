import type { Response } from "express";
import { prisma } from "../lib/prisma.js";
import { AppError } from "../lib/AppError.js";
import { recordAuditLog } from "./auditService.js";
import { printReceiptTicket } from "../printing/PrinterService.js";
import { streamDocumentPdf } from "../printing/DocumentPdf.js";
import { getReceiptDocument } from "./documentService.js";
import { toReceiptDto } from "./mappers.js";
import type { RequestContext } from "./authService.js";

async function findReceiptOrThrow(id: string) {
  const receipt = await prisma.receipt.findUnique({ where: { id } });
  if (!receipt) {
    throw AppError.notFound("Receipt not found");
  }
  return receipt;
}

/** The receipt as a PDF — the same RECEIPT document the printer and the preview use. */
export async function streamReceiptPdfById(id: string, res: Response) {
  const receipt = await findReceiptOrThrow(id);
  streamDocumentPdf(res, await getReceiptDocument(id), `receipt-R${receipt.receiptNumber}.pdf`);
}

/**
 * A receipt's first successful print sets printedAt; every print attempt
 * after that is a reprint (§14, §21 — RECEIPT_PRINTED vs
 * RECEIPT_REPRINTED). Same honest-fail-with-retry pattern as the kitchen
 * printer either way. The receipt keeps its number: this prints the same
 * document again, it never creates another.
 */
export async function printReceipt(id: string, actorId: string, ctx: RequestContext) {
  const receipt = await findReceiptOrThrow(id);
  const result = await printReceiptTicket(await getReceiptDocument(id));

  const isReprint = receipt.printedAt !== null;

  if (!result.success) {
    const updated = await prisma.receipt.update({ where: { id }, data: { printFailedAt: new Date() } });
    return toReceiptDto(updated);
  }

  const updated = await prisma.receipt.update({
    where: { id },
    data: isReprint
      ? { reprintCount: { increment: 1 }, printFailedAt: null }
      : { printedAt: new Date(), printFailedAt: null },
  });

  await recordAuditLog({
    userId: actorId,
    action: isReprint ? "RECEIPT_REPRINTED" : "RECEIPT_PRINTED",
    entityType: "Receipt",
    entityId: id,
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  return toReceiptDto(updated);
}
