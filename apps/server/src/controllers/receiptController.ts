import type { Request, Response } from "express";
import * as receiptService from "../services/receiptService.js";

function requestContext(req: Request) {
  return { ip: req.ip, userAgent: req.headers["user-agent"] };
}

export async function getReceiptPdfHandler(req: Request, res: Response) {
  await receiptService.streamReceiptPdfById(req.params.id!, res);
}

export async function printReceiptHandler(req: Request, res: Response) {
  const dto = await receiptService.printReceipt(req.params.id!, req.user!.id, requestContext(req));
  res.json({ data: dto });
}
