import type { Response } from "express";
import { prisma } from "../lib/prisma.js";
import { AppError } from "../lib/AppError.js";
import { recordAuditLog } from "./auditService.js";
import { printReceiptTicket } from "../printing/PrinterService.js";
import { streamReceiptPdf } from "../printing/ReceiptPdf.js";
import { aggregateReceiptLines, summarizeBillOrders } from "./receiptLines.js";
import { toReceiptDto } from "./mappers.js";
import type { RequestContext } from "./authService.js";

const receiptInclude = {
  payment: {
    include: {
      method: true,
      cashier: true,
      bill: {
        include: {
          tableSession: { include: { table: true } },
          orders: { include: { order: { include: { items: true, waiter: true } } } },
        },
      },
    },
  },
};

async function findReceiptFull(id: string) {
  const receipt = await prisma.receipt.findUnique({ where: { id }, include: receiptInclude });
  if (!receipt) {
    throw AppError.notFound("Receipt not found");
  }
  return receipt;
}

export async function streamReceiptPdfById(id: string, res: Response) {
  const receipt = await findReceiptFull(id);
  const { orderNumbers, subtotal, discountTotal } = summarizeBillOrders(receipt.payment.bill.orders);
  streamReceiptPdf(res, {
    receiptNumber: receipt.receiptNumber,
    orderNumbers,
    tableNumber: receipt.payment.bill.tableSession.table.number,
    waiterName: receipt.payment.bill.orders[0]?.order.waiter.name ?? "-",
    cashierName: receipt.payment.cashier.name,
    methodLabel: receipt.payment.channel ?? receipt.payment.method.label,
    reference: receipt.payment.reference,
    createdAt: receipt.payment.createdAt,
    lines: aggregateReceiptLines(receipt.payment.bill),
    subtotal,
    discountTotal,
    billTotal: receipt.payment.bill.total.toString(),
    amountPaid: receipt.payment.amount.toString(),
    change: receipt.payment.change.toString(),
  });
}

/**
 * A receipt's first successful print sets printedAt; every print attempt
 * after that is a reprint (§14, §21 — RECEIPT_PRINTED vs
 * RECEIPT_REPRINTED). Same honest-fail-with-retry pattern as the kitchen
 * printer either way.
 */
export async function printReceipt(id: string, actorId: string, ctx: RequestContext) {
  const receipt = await findReceiptFull(id);

  const { orderNumbers, subtotal, discountTotal } = summarizeBillOrders(receipt.payment.bill.orders);
  const result = await printReceiptTicket({
    receiptNumber: receipt.receiptNumber,
    orderNumbers,
    tableNumber: receipt.payment.bill.tableSession.table.number,
    waiterName: receipt.payment.bill.orders[0]?.order.waiter.name ?? "-",
    cashierName: receipt.payment.cashier.name,
    methodLabel: receipt.payment.channel ?? receipt.payment.method.label,
    reference: receipt.payment.reference,
    createdAt: receipt.payment.createdAt,
    lines: aggregateReceiptLines(receipt.payment.bill),
    subtotal,
    discountTotal,
    billTotal: receipt.payment.bill.total.toString(),
    amountPaid: receipt.payment.amount.toString(),
    change: receipt.payment.change.toString(),
  });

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
