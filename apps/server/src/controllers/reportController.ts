import type { Request, Response } from "express";
import * as reportService from "../services/reportService.js";
import { parseDateQuery } from "./dateQuery.js";

export async function dailySummaryHandler(_req: Request, res: Response) {
  res.json({ data: await reportService.dailySummary() });
}

// Product/Staff/Payment/Cancellation reports cover one restaurant-local
// calendar date: `date=YYYY-MM-DD`, or today (live) when omitted.

export async function productReportHandler(req: Request, res: Response) {
  res.json({ data: await reportService.productReport(parseDateQuery(req.query.date)) });
}

export async function staffReportHandler(req: Request, res: Response) {
  res.json({ data: await reportService.staffReport(parseDateQuery(req.query.date)) });
}

export async function paymentReportHandler(req: Request, res: Response) {
  res.json({ data: await reportService.paymentReport(parseDateQuery(req.query.date)) });
}

export async function salesByOrderTypeHandler(req: Request, res: Response) {
  res.json({ data: await reportService.salesByOrderType(parseDateQuery(req.query.date)) });
}

export async function onlinePaymentsByMethodHandler(req: Request, res: Response) {
  res.json({ data: await reportService.onlinePaymentsByMethod(parseDateQuery(req.query.date)) });
}

export async function cancellationReportHandler(req: Request, res: Response) {
  res.json({ data: await reportService.cancellationReport(parseDateQuery(req.query.date)) });
}
