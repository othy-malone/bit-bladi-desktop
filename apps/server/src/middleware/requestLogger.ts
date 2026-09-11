import crypto from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { logger } from "../lib/logger.js";

/**
 * Gives every request an id (returned as the X-Request-Id header, and in any
 * "Something went wrong" message — see errorHandler.ts) and logs one line when
 * it finishes: method, path (no query string), status, duration, user id.
 * Never the body — PINs, payment details and tokens live there.
 */
export function requestLogger(req: Request, res: Response, next: NextFunction) {
  const requestId = crypto.randomUUID();
  res.locals.requestId = requestId;
  res.setHeader("X-Request-Id", requestId);
  const started = process.hrtime.bigint();

  res.on("finish", () => {
    const entry = {
      requestId,
      method: req.method,
      path: req.originalUrl.split("?")[0],
      status: res.statusCode,
      ms: Math.round(Number(process.hrtime.bigint() - started) / 1e6),
      userId: req.user?.id,
    };
    if (res.statusCode >= 500) logger.error(entry, "request failed");
    else if (entry.path?.endsWith("/health")) logger.debug(entry, "request");
    else logger.info(entry, "request");
  });

  next();
}
