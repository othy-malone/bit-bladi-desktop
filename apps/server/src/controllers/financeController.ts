import type { Request, Response } from "express";
import { AppError } from "../lib/AppError.js";
import * as financeAnalyticsService from "../services/financeAnalyticsService.js";
import { ANALYTICS_PERIODS, type AnalyticsPeriod } from "@bit-bladi/types";

function parsePeriod(value: unknown): AnalyticsPeriod {
  if (typeof value === "string" && (ANALYTICS_PERIODS as readonly string[]).includes(value)) {
    return value as AnalyticsPeriod;
  }
  throw AppError.badRequest(`period must be one of ${ANALYTICS_PERIODS.join(", ")}`);
}

export async function salesAnalyticsHandler(req: Request, res: Response) {
  const period = parsePeriod(req.query.period);
  res.json({ data: await financeAnalyticsService.salesAnalytics(period) });
}

export async function expenseAnalyticsHandler(req: Request, res: Response) {
  const period = parsePeriod(req.query.period);
  res.json({ data: await financeAnalyticsService.expenseAnalytics(period) });
}

export async function paymentBalancesHandler(_req: Request, res: Response) {
  res.json({ data: await financeAnalyticsService.paymentBalances() });
}
