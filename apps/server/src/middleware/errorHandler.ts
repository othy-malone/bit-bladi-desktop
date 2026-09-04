import type { NextFunction, Request, Response } from "express";
import { AppError } from "../lib/AppError.js";
import { logger } from "../lib/logger.js";

export function notFoundHandler(_req: Request, _res: Response, next: NextFunction) {
  next(AppError.notFound("Route not found"));
}

/** Central error handler — every route funnels errors here via next(err) rather than handling inline. */
export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof AppError) {
    if (err.statusCode >= 500) {
      logger.error({ err }, err.message);
    }
    return res.status(err.statusCode).json({ error: { code: err.code, message: err.message } });
  }

  logger.error({ err }, "Unhandled error");
  res.status(500).json({ error: { code: "INTERNAL_ERROR", message: "Something went wrong" } });
}
