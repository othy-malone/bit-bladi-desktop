import type { Request, Response } from "express";
import { REFUND_STATUSES, type RefundStatus } from "@bit-bladi/types";
import * as refundService from "../services/refundService.js";
import { AppError } from "../lib/AppError.js";
import type { DecideRefundInput, RequestRefundInput } from "@bit-bladi/validation";

function requestContext(req: Request) {
  return { ip: req.ip, userAgent: req.headers["user-agent"] };
}

export async function listHandler(req: Request, res: Response) {
  const status = req.query.status;
  if (status !== undefined && !(REFUND_STATUSES as readonly string[]).includes(String(status))) {
    throw AppError.badRequest(`status must be one of ${REFUND_STATUSES.join(", ")}`);
  }
  res.json({ data: await refundService.list(status as RefundStatus | undefined) });
}

export async function requestHandler(req: Request, res: Response) {
  const refund = await refundService.request(req.body as RequestRefundInput, req.user!, requestContext(req));
  res.status(201).json({ data: refund });
}

export async function approveHandler(req: Request, res: Response) {
  const { decisionReason } = req.body as DecideRefundInput;
  res.json({ data: await refundService.decide(req.params.id!, "APPROVED", decisionReason, req.user!, requestContext(req)) });
}

export async function rejectHandler(req: Request, res: Response) {
  const { decisionReason } = req.body as DecideRefundInput;
  res.json({ data: await refundService.decide(req.params.id!, "REJECTED", decisionReason, req.user!, requestContext(req)) });
}

export async function completeHandler(req: Request, res: Response) {
  res.json({ data: await refundService.complete(req.params.id!, req.user!, requestContext(req)) });
}
