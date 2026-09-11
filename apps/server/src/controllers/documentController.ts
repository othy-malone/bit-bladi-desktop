import type { Request, Response } from "express";
import * as documentService from "../services/documentService.js";

/** All read-only: previewing a document never creates, changes or numbers anything. */
export async function getReceiptDocumentHandler(req: Request, res: Response) {
  res.json({ data: await documentService.getReceiptDocument(req.params.receiptId!) });
}

export async function getBillDocumentHandler(req: Request, res: Response) {
  res.json({ data: await documentService.getBillDocumentForTable(req.params.tableId!) });
}

export async function getKotDocumentHandler(req: Request, res: Response) {
  res.json({ data: await documentService.getKotDocument(req.params.kitchenOrderId!) });
}
