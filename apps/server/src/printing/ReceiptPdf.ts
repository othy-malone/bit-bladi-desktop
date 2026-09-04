import PDFDocument from "pdfkit";
import type { Response } from "express";
import { formatMoney } from "@bit-bladi/types";
import { drawLogo } from "./logoPath.js";

const RESTAURANT_PHONE = "0798022831";

export interface ReceiptPdfInput {
  receiptNumber: number;
  orderNumbers: number[];
  tableNumber: string;
  waiterName: string;
  cashierName: string;
  methodLabel: string;
  reference: string | null;
  createdAt: Date;
  lines: { name: string; quantity: number; price: string }[];
  subtotal: string;
  discountTotal: string;
  billTotal: string;
  amountPaid: string;
  change: string;
}

/** Thermal-receipt-shaped PDF (§14) — always available regardless of whether a physical receipt printer is configured. */
export function streamReceiptPdf(res: Response, input: ReceiptPdfInput) {
  const doc = new PDFDocument({ size: [227, 550], margin: 14 });
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `inline; filename="receipt-${input.receiptNumber}.pdf"`);
  doc.pipe(res);

  drawLogo(doc);
  // Standard PDF fonts (Helvetica etc.) are WinAnsi-encoded and can't shape
  // Arabic script — rendering "بت بلدي" here without an embedded Arabic
  // font produces garbled glyphs, so the Arabic name is left to the plain-
  // text ticket log (PrinterService.ts) where no font rendering is involved.
  doc.fontSize(14).text("BIT BLADI", { align: "center" });
  doc.fontSize(8).text("South Sudanese Restaurant", { align: "center" });
  doc.text(`Tel: ${RESTAURANT_PHONE}`, { align: "center" });
  doc.moveDown();

  doc.fontSize(9);
  doc.text(`Table: ${input.tableNumber}`);
  doc.text(`Order: ${input.orderNumbers.map((n) => `#${n}`).join(", ")}`);
  doc.text(`Waiter: ${input.waiterName}`);
  doc.text(`Date: ${input.createdAt.toLocaleDateString()}`);
  doc.text(`Time: ${input.createdAt.toLocaleTimeString()}`);
  doc.moveDown();

  for (const line of input.lines) {
    const label = line.quantity > 1 ? `${line.name} x${line.quantity}` : line.name;
    const amount = formatMoney(Number(line.price) * line.quantity, { withSymbol: false });
    doc.text(`${label}  ${amount}`);
  }

  doc.moveDown(0.5);
  doc.text("--------------------------");
  doc.text(`Subtotal: ${formatMoney(input.subtotal, { withSymbol: false })}`);
  if (Number(input.discountTotal) > 0) {
    doc.text(`Discount: -${formatMoney(input.discountTotal, { withSymbol: false })}`);
  }
  doc.fontSize(11).text(`TOTAL: ${formatMoney(input.billTotal, { withSymbol: false })}`);
  doc.fontSize(9).text(`Payment: ${input.methodLabel}`);
  if (input.reference) {
    doc.text(`Reference: ${input.reference}`);
  }
  doc.text(`Paid: ${formatMoney(input.amountPaid, { withSymbol: false })}`);
  if (Number(input.change) > 0) {
    doc.text(`Change: ${formatMoney(input.change, { withSymbol: false })}`);
  }
  doc.text(`Receipt #${input.receiptNumber}`);
  doc.text(`Cashier: ${input.cashierName}`);
  doc.moveDown();
  doc.text("Thank You", { align: "center" });

  doc.end();
}
