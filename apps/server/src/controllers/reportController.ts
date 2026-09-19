import type { Request, Response } from "express";
import * as reportService from "../services/reportService.js";

export async function dailySummaryHandler(_req: Request, res: Response) {
  res.json({ data: await reportService.dailySummary() });
}

export async function productReportHandler(_req: Request, res: Response) {
  res.json({ data: await reportService.productReport() });
}

export async function staffReportHandler(_req: Request, res: Response) {
  res.json({ data: await reportService.staffReport() });
}

export async function paymentReportHandler(_req: Request, res: Response) {
  res.json({ data: await reportService.paymentReport() });
}

export async function salesByOrderTypeHandler(_req: Request, res: Response) {
  res.json({ data: await reportService.salesByOrderType() });
}

export async function onlinePaymentsByMethodHandler(_req: Request, res: Response) {
  res.json({ data: await reportService.onlinePaymentsByMethod() });
}

export async function cancellationReportHandler(_req: Request, res: Response) {
  res.json({ data: await reportService.cancellationReport() });
}
