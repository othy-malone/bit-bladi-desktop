import PDFDocument from "pdfkit";
import type { Response } from "express";
import { formatMoney } from "@bit-bladi/types";
import type { BusinessDayDto } from "@bit-bladi/types";
import { drawLogo } from "./logoPath.js";

/** The business-day close report (§19) — screen view is the JSON DTO itself; this is the PDF export/print copy. */
export function streamBusinessDayPdf(res: Response, day: BusinessDayDto) {
  const doc = new PDFDocument({ size: "A5", margin: 36 });
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `inline; filename="business-day-${day.id}.pdf"`);
  doc.pipe(res);

  drawLogo(doc, 70);

  doc.fontSize(16).text("BIT BLADI — Business Day Report", { align: "center" });
  doc.moveDown();

  doc.fontSize(10);
  doc.text(`Opened: ${new Date(day.openedAt).toLocaleString()} by ${day.openedByName}`);
  doc.text(
    day.closedAt
      ? `Closed: ${new Date(day.closedAt).toLocaleString()} by ${day.closedByName ?? "-"}`
      : "Status: still open"
  );
  doc.moveDown();

  doc.fontSize(12).text("Payment Totals", { underline: true });
  doc.fontSize(10);
  doc.text(`Cash:    ${formatMoney(day.cashTotal ?? "0")}`);
  doc.text(`M-Pesa:  ${formatMoney(day.mpesaTotal ?? "0")}`);
  doc.text(`Card:    ${formatMoney(day.cardTotal ?? "0")}`);
  doc.moveDown(0.5);
  doc.fontSize(12).text(`TOTAL: ${formatMoney(day.grandTotal ?? "0")}`);

  doc.end();
}
