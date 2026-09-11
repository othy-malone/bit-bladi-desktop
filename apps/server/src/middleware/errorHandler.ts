import type { NextFunction, Request, Response } from "express";
import { AppError } from "../lib/AppError.js";
import { logger } from "../lib/logger.js";

export function notFoundHandler(_req: Request, _res: Response, next: NextFunction) {
  next(AppError.notFound("Route not found"));
}

/** Central error handler — every route funnels errors here via next(err) rather than handling inline. */
export function errorHandler(err: unknown, req: Request, res: Response, next: NextFunction) {
  const requestId = res.locals.requestId as string | undefined;

  // A streaming response (a PDF: bill/receipt/report) can fail mid-stream,
  // after res.setHeader/write already sent the response head — calling
  // res.status()/json() at that point would throw "Cannot set headers after
  // they are sent" (a second, masking error) instead of the real one.
  // Delegating to Express's own default handler is the documented way to
  // safely end an already-started response instead.
  if (res.headersSent) {
    logger.error({ err, requestId, path: req.path }, "Error after response headers were already sent (likely mid-stream)");
    next(err);
    return;
  }
  if (err instanceof AppError) {
    if (err.statusCode >= 500) {
      logger.error({ err, requestId, path: req.path }, err.message);
    }
    return res.status(err.statusCode).json({ error: { code: err.code, message: err.message } });
  }

  // Never the stack trace or internals to the client — just a short
  // reference staff can give a manager, who finds it in the server log.
  logger.error({ err, requestId, path: req.path }, "Unhandled error");
  const reference = requestId?.slice(0, 8);
  res.status(500).json({
    error: {
      code: "INTERNAL_ERROR",
      message: reference
        ? `Something went wrong. If it keeps happening, tell a manager this reference: ${reference}`
        : "Something went wrong",
      requestId,
    },
  });
}
