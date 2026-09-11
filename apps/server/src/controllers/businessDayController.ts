import type { Request, Response } from "express";
import * as businessDayService from "../services/businessDayService.js";
import * as financeAnalyticsService from "../services/financeAnalyticsService.js";
import { streamBusinessDayPdf } from "../printing/BusinessDayPdf.js";
import type { OpenBusinessDayInput, CloseBusinessDayInput } from "@bit-bladi/validation";

function requestContext(req: Request) {
  return { ip: req.ip, userAgent: req.headers["user-agent"] };
}

export async function getCurrentHandler(_req: Request, res: Response) {
  const day = await businessDayService.getCurrent();
  res.json({ data: day });
}

export async function getStatusHandler(_req: Request, res: Response) {
  res.json({ data: await businessDayService.getStatus() });
}

export async function getPdfHandler(req: Request, res: Response) {
  const day = await businessDayService.getById(req.params.id!);
  streamBusinessDayPdf(res, day);
}

export async function openHandler(req: Request, res: Response) {
  const { openingCash } = req.body as OpenBusinessDayInput;
  const day = await businessDayService.open(req.user!.id, requestContext(req), openingCash ?? 0);
  res.status(201).json({ data: day });
}

export async function closeHandler(req: Request, res: Response) {
  const { actualCashCounted } = req.body as CloseBusinessDayInput;
  const day = await businessDayService.close(req.user!.id, requestContext(req), actualCashCounted ?? null);
  res.json({ data: day });
}

export async function getCashBalanceHandler(_req: Request, res: Response) {
  res.json({ data: await financeAnalyticsService.cashBalance() });
}
