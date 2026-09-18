import type { Request, Response } from "express";
import * as documentService from "../services/documentService.js";

/** All read-only: previewing a document never creates, changes or numbers anything. */
export async function getReceiptDocumentHandler(req: Request, res: Response) {
  res.json({ data: await documentService.getReceiptDocument(req.params.receiptId!) });
}

export async function getBillDocumentHandler(req: Request, res: Response) {
  res.json({ data: await documentService.getBillDocumentForTable(req.params.tableId!) });
}

/**
 * The same BILL preview for one online order. Separate only because the
 * ONLINE pseudo-table has many open sessions at once, so the table id can't
 * pick one out — the document itself is built by the very same
 * getBillDocumentForSession the table route ends up calling.
 */
export async function getSessionBillDocumentHandler(req: Request, res: Response) {
  res.json({ data: await documentService.getBillDocumentForSession(req.params.sessionId!) });
}

/** The signable shortage form — read-only, like every preview here. */
export async function getAccountabilityDocumentHandler(req: Request, res: Response) {
  res.json({ data: await documentService.getAccountabilityDocument(req.params.discrepancyId!) });
}

export async function getKotDocumentHandler(req: Request, res: Response) {
  res.json({ data: await documentService.getKotDocument(req.params.kitchenOrderId!) });
}
