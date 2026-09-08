import type { Request, Response } from "express";
import * as paymentService from "../services/paymentService.js";
import type { RecordPaymentInput, VoidPaymentInput } from "@bit-bladi/validation";

function requestContext(req: Request) {
  return { ip: req.ip, userAgent: req.headers["user-agent"] };
}

export async function recordPaymentHandler(req: Request, res: Response) {
  const input = req.body as RecordPaymentInput;
  const result = await paymentService.recordPayment(input, req.user!.id, requestContext(req));
  res.status(201).json({ data: result });
}

export async function voidPaymentHandler(req: Request, res: Response) {
  const { reason } = req.body as VoidPaymentInput;
  const result = await paymentService.voidPayment(req.params.id!, reason, req.user!, requestContext(req));
  res.json({ data: result });
}
