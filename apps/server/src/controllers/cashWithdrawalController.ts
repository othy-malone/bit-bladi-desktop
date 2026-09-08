import type { Request, Response } from "express";
import * as cashWithdrawalService from "../services/cashWithdrawalService.js";
import type { CreateWithdrawalInput, VoidWithdrawalInput } from "@bit-bladi/validation";

function requestContext(req: Request) {
  return { ip: req.ip, userAgent: req.headers["user-agent"] };
}

function parseDateQuery(value: unknown): Date | undefined {
  if (typeof value !== "string" || !value) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

export async function listWithdrawalsHandler(req: Request, res: Response) {
  const data = await cashWithdrawalService.listWithdrawals({
    from: parseDateQuery(req.query.from),
    to: parseDateQuery(req.query.to),
  });
  res.json({ data });
}

export async function createWithdrawalHandler(req: Request, res: Response) {
  const withdrawal = await cashWithdrawalService.createWithdrawal(
    req.body as CreateWithdrawalInput,
    req.user!,
    requestContext(req)
  );
  res.status(201).json({ data: withdrawal });
}

export async function voidWithdrawalHandler(req: Request, res: Response) {
  const { reason } = req.body as VoidWithdrawalInput;
  const withdrawal = await cashWithdrawalService.voidWithdrawal(req.params.id!, reason, req.user!, requestContext(req));
  res.json({ data: withdrawal });
}
