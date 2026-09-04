import type { Request, Response } from "express";
import { AppError } from "../lib/AppError.js";
import * as shiftService from "../services/shiftService.js";
import { streamShiftReportPdf } from "../printing/ShiftReportPdf.js";
import type { CloseShiftInput, OpenShiftInput, OverrideCloseShiftInput } from "@bit-bladi/validation";

function requestContext(req: Request) {
  return { ip: req.ip, userAgent: req.headers["user-agent"] };
}

function actor(req: Request) {
  return req.user!;
}

export async function getMineHandler(req: Request, res: Response) {
  res.json({ data: await shiftService.getMine(req.user!.id) });
}

export async function listHandler(req: Request, res: Response) {
  const status = req.query.status;
  if (status !== undefined && status !== "OPEN" && status !== "CLOSED") {
    throw AppError.badRequest("status must be OPEN or CLOSED");
  }
  res.json({ data: await shiftService.list(status) });
}

export async function openHandler(req: Request, res: Response) {
  const { openingCash } = req.body as OpenShiftInput;
  const shift = await shiftService.open(req.user!.id, openingCash, requestContext(req));
  res.status(201).json({ data: shift });
}

export async function getBalanceHandler(req: Request, res: Response) {
  const cashCountedParam = req.query.cashCounted;
  let cashCounted: number | undefined;
  if (cashCountedParam !== undefined) {
    const parsed = Number(cashCountedParam);
    if (!Number.isFinite(parsed) || parsed < 0) {
      throw AppError.badRequest("cashCounted must be a non-negative number");
    }
    cashCounted = parsed;
  }
  const balance = await shiftService.getBalance(req.params.id!, actor(req), cashCounted);
  res.json({ data: balance });
}

export async function getPendingBillsHandler(req: Request, res: Response) {
  const bills = await shiftService.getPendingBills(req.params.id!, actor(req));
  res.json({ data: bills });
}

export async function closeHandler(req: Request, res: Response) {
  const { cashCounted } = req.body as CloseShiftInput;
  const result = await shiftService.close(req.params.id!, cashCounted, actor(req), requestContext(req));
  res.json({ data: result });
}

export async function overrideCloseHandler(req: Request, res: Response) {
  const input = req.body as OverrideCloseShiftInput;
  const result = await shiftService.overrideClose(req.params.id!, input, actor(req), requestContext(req));
  res.json({ data: result });
}

export async function getReportHandler(req: Request, res: Response) {
  const report = await shiftService.getReport(req.params.id!, actor(req));
  res.json({ data: report });
}

export async function getReportPdfHandler(req: Request, res: Response) {
  const report = await shiftService.getReport(req.params.id!, actor(req));
  streamShiftReportPdf(res, report);
}

export async function printReportHandler(req: Request, res: Response) {
  const result = await shiftService.printReport(req.params.id!, actor(req), requestContext(req));
  res.json({ data: result });
}
