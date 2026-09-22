import PDFDocument from "pdfkit";
import type { Response } from "express";
import { formatMoney } from "@bit-bladi/types";
import type { ShiftReportDto } from "@bit-bladi/types";
import { drawLogo } from "./logoPath.js";

/** Final shift report — screen view is the JSON DTO itself; this is the PDF export/print copy (mirrors BusinessDayPdf.ts). */
export function streamShiftReportPdf(res: Response, report: ShiftReportDto) {
  const { shift } = report;
  const doc = new PDFDocument({ size: "A5", margin: 36 });
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `inline; filename="shift-${shift.shiftNumber}-report.pdf"`);
  doc.pipe(res);

  drawLogo(doc, 70);

  // Standard PDF fonts can't shape Arabic script (see DocumentPdf.ts) — the
  // Arabic name is left to the plain-text printer ticket in PrinterService.ts.
  doc.fontSize(16).text("BIT BLADI — Final Shift Report", { align: "center" });
  doc.moveDown();

  doc.fontSize(10);
  doc.text(`Cashier: ${shift.cashierName}`);
  doc.text(`Shift: #${shift.shiftNumber}`);
  doc.text(`Opened: ${new Date(shift.openedAt).toLocaleString()}`);
  doc.text(`Closed: ${shift.closedAt ? new Date(shift.closedAt).toLocaleString() : "-"}`);
  doc.moveDown();

  doc.fontSize(12).text("Sales", { underline: true });
  doc.fontSize(10);
  doc.text(`Opening Cash:      ${formatMoney(shift.openingCash)}`);
  doc.text(`Cash Sales:        ${formatMoney(report.cashSales)}`);
  doc.text(`M-Pesa Paybill:    ${formatMoney(report.mpesaPaybill)}`);
  doc.text(`M-Pesa Send Money: ${formatMoney(report.mpesaSendMoney)}`);
  doc.text(`M-Pesa Pochi:      ${formatMoney(report.mpesaPochi)}`);
  // Ordinary M-Pesa, on its own rail because it is counted separately
  // (§ online settlement, 2026-09-19). Always shown, like the three above:
  // a zero here says the rail took nothing, and leaving it out would make
  // the M-Pesa lines short of the M-Pesa inside Total Sales.
  doc.text(`Online M-Pesa:     ${formatMoney(report.mpesaOnline)}`);
  doc.text(`Card Sales:        ${formatMoney(report.cardSales)}`);
  // Shown only when there were any, and labelled as not-in-the-drawer:
  // this money was collected by the delivery platform, so it is part of
  // Total Sales but never part of Expected Cash below.
  if (Number(report.onlineSales) > 0) {
    doc.text(`Paid Online:       ${formatMoney(report.onlineSales)}  (not in drawer)`);
  }
  doc.fontSize(11).text(`Total Sales:       ${formatMoney(report.totalSales)}`);
  doc.moveDown();

  doc.fontSize(12).text("Cash Balance", { underline: true });
  doc.fontSize(10);
  doc.text(`Expected Cash:     ${formatMoney(Number(shift.openingCash) + Number(report.cashSales))}`);
  doc.text(`Cash Counted:      ${formatMoney(shift.cashCounted ?? "0")}`);
  doc.text(`Cash Difference:   ${formatMoney(shift.cashDifference ?? "0")}`);
  doc.moveDown();

  doc.fontSize(12).text("Activity", { underline: true });
  doc.fontSize(10);
  doc.text(`Paid Orders:       ${report.paidOrders}`);
  doc.text(`Cancelled Orders:  ${report.cancelledOrders}`);
  doc.text(`Discounts:         ${formatMoney(report.discountsTotal)}`);
  doc.text(`Pending Bills:     ${report.pendingBillsCount}`);
  doc.moveDown();

  if (report.status === "BALANCED") {
    doc.fontSize(12).text("SHIFT STATUS: BALANCED", { align: "center" });
  } else {
    doc.fontSize(12).text("SHIFT STATUS: CLOSED WITH MANAGER OVERRIDE", { align: "center" });
    doc.fontSize(9);
    doc.text(`Override reason: ${shift.overrideReason ?? "-"}`);
    doc.text(`Overridden by: ${shift.overrideByName ?? "-"}`);
    doc.text(`Overridden at: ${shift.overrideAt ? new Date(shift.overrideAt).toLocaleString() : "-"}`);
  }

  doc.end();
}
