import PDFDocument from "pdfkit";
import type { Response } from "express";
import { formatMoney } from "@bit-bladi/types";
import { drawLogo } from "./logoPath.js";

const RESTAURANT_PHONE = "0798022831";

export interface PreBillPdfInput {
  tableNumber: string;
  waiterName: string;
  printedAt: Date;
  lines: { name: string; quantity: number; price: string }[];
  total: string;
}

/**
 * The waiter's pre-payment bill (§ product decision 2026-09-03) — an
 * itemized check for the customer to review before paying. Deliberately
 * carries no payment method or receipt number: it is not proof of payment,
 * only the cashier's Receipt (see ReceiptPdf.ts) is that.
 *
 * Returns a Promise that resolves only once every byte has actually been
 * written to the response, and rejects on a real stream error — previously
 * this was fire-and-forget (the caller never awaited it, and nothing
 * listened for an error on either the PDFDocument or the response), so a
 * failure partway through generating/writing the PDF (a bad asset, the
 * client disconnecting mid-stream) was silently swallowed: no log, no
 * error surfaced to the client, tableService.printBill's caller had no way
 * to know it happened.
 */
export function streamPreBillPdf(res: Response, input: PreBillPdfInput): Promise<void> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: [227, 550], margin: 14 });
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="bill-table-${input.tableNumber}.pdf"`);

    doc.on("error", reject);
    res.on("error", reject);
    res.on("finish", resolve);

    doc.pipe(res);

    drawLogo(doc);
    doc.fontSize(14).text("BIT BLADI", { align: "center" });
    doc.fontSize(8).text("S. Sudanese Restaurant", { align: "center" });
    doc.text(`Tel: ${RESTAURANT_PHONE}`, { align: "center" });
    doc.fontSize(10).text("BILL", { align: "center" });
    doc.moveDown();

    doc.fontSize(9);
    doc.text(`Table: ${input.tableNumber}`);
    doc.text(`Waiter: ${input.waiterName}`);
    doc.text(`Date: ${input.printedAt.toLocaleDateString()}`);
    doc.text(`Time: ${input.printedAt.toLocaleTimeString()}`);
    doc.moveDown();

    for (const line of input.lines) {
      const label = line.quantity > 1 ? `${line.name} x${line.quantity}` : line.name;
      const amount = formatMoney(Number(line.price) * line.quantity, { withSymbol: false });
      doc.text(`${label}  ${amount}`);
    }

    doc.moveDown(0.5);
    doc.text("--------------------------");
    doc.fontSize(11).text(`TOTAL: ${formatMoney(input.total, { withSymbol: false })}`);
    doc.fontSize(8).text("This is not a payment receipt.", { align: "center" });
    doc.moveDown();
    doc.fontSize(9).text("Please pay at the cashier", { align: "center" });

    doc.end();
  });
}
