import PDFDocument from "pdfkit";
import type { Response } from "express";
import type { PrintDocumentDto, PrintDocumentRow } from "@bit-bladi/types";
import { drawLogo } from "./logoPath.js";

// 80 mm thermal paper = 226.77 pt wide.
const PAGE_WIDTH = 227;
const MARGIN = 12;
const USABLE = PAGE_WIDTH - MARGIN * 2;
const QTY_WIDTH = 24;
const LAST_WIDTH = 58;
const ITEM_WIDTH = USABLE - QTY_WIDTH - LAST_WIDTH - 6;

// pdfkit's built-in monospaced faces — a thermal-printer look with no font
// file to ship (the packaged desktop app bundles nothing extra for this).
const FONT = "Courier";
const FONT_BOLD = "Courier-Bold";
const BASE_SIZE = 8;
const LARGE_SIZE = 10.5;

function useFont(doc: PDFKit.PDFDocument, row: { bold?: boolean; large?: boolean }) {
  doc.font(row.bold ? FONT_BOLD : FONT).fontSize(row.large ? LARGE_SIZE : BASE_SIZE);
}

/** Draws every row top to bottom and returns where the content ends. */
function drawRows(doc: PDFKit.PDFDocument, rows: PrintDocumentRow[]): number {
  for (const row of rows) {
    switch (row.kind) {
      case "logo":
        drawLogo(doc);
        break;
      case "center":
        useFont(doc, row);
        doc.text(row.text, MARGIN, doc.y, { width: USABLE, align: "center" });
        break;
      case "pair": {
        // Label left, value flush right on the same line.
        useFont(doc, row);
        const y = doc.y;
        const valueWidth = doc.widthOfString(row.value);
        const labelWidth = USABLE - valueWidth - 6;
        const labelHeight = doc.heightOfString(row.label, { width: labelWidth });
        doc.text(row.label, MARGIN, y, { width: labelWidth });
        doc.text(row.value, MARGIN, y, { width: USABLE, align: "right" });
        doc.x = MARGIN;
        doc.y = y + Math.max(labelHeight, doc.currentLineHeight(true));
        break;
      }
      case "columns": {
        // Item wraps inside its own column; Qty and Price/Notes stay put.
        useFont(doc, row);
        const y = doc.y;
        const itemHeight = doc.heightOfString(row.item, { width: ITEM_WIDTH });
        doc.text(row.item, MARGIN, y, { width: ITEM_WIDTH });
        doc.text(row.qty, MARGIN + ITEM_WIDTH + 6, y, { width: QTY_WIDTH, align: "right" });
        doc.text(row.last, MARGIN + ITEM_WIDTH + 6 + QTY_WIDTH, y, { width: LAST_WIDTH, align: "right" });
        doc.x = MARGIN;
        doc.y = y + Math.max(itemHeight, doc.currentLineHeight(true));
        break;
      }
      case "note":
        doc.font(FONT).fontSize(BASE_SIZE);
        doc.text(row.text, MARGIN + 14, doc.y, { width: USABLE - 14 });
        doc.x = MARGIN;
        break;
      case "divider": {
        // Solid run of dashes, edge to edge, like the thermal ticket.
        doc.font(FONT).fontSize(BASE_SIZE);
        const y = doc.y;
        const count = Math.floor(USABLE / doc.widthOfString("-"));
        doc.text("-".repeat(count), MARGIN, y, { width: USABLE, lineBreak: false });
        doc.x = MARGIN;
        doc.y = y + doc.currentLineHeight(true);
        break;
      }
      case "signature": {
        // A ruled line to sign on, with its caption underneath — the same
        // shape the thermal ticket and the on-screen preview produce. The
        // accountability form is the document this exists for, so dropping
        // it here would silently remove the whole point of the page.
        doc.font(FONT).fontSize(BASE_SIZE);
        doc.y += BASE_SIZE;
        const lineY = doc.y;
        const width = Math.min(USABLE, 220);
        doc.moveTo(MARGIN, lineY).lineTo(MARGIN + width, lineY).dash(1, { space: 2 }).stroke().undash();
        doc.y = lineY + 3;
        doc.text(row.label, MARGIN, doc.y, { width: USABLE });
        doc.x = MARGIN;
        break;
      }
      case "blank":
        doc.y += BASE_SIZE;
        break;
    }
  }
  return doc.y;
}

/**
 * Any printed document (receipt, bill, KOT) as a thermal-receipt-shaped
 * PDF — same rows as the paper ticket, in a monospaced font on an 80 mm
 * page whose height fits the content exactly, however long it is.
 */
export function streamDocumentPdf(res: Response, document: PrintDocumentDto, fileName: string) {
  // Measure on a throwaway document first, so the real page is exactly as
  // tall as the content — never cut off, no empty tail of paper.
  const probe = new PDFDocument({ size: [PAGE_WIDTH, 5000], margin: MARGIN });
  const contentEnd = drawRows(probe, document.rows);
  probe.end();

  const doc = new PDFDocument({ size: [PAGE_WIDTH, Math.ceil(contentEnd + MARGIN)], margin: MARGIN });
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `inline; filename="${fileName}"`);
  doc.pipe(res);
  drawRows(doc, document.rows);
  doc.end();
}
