import type { NextFunction, Request, Response } from "express";
import { Prisma } from "@prisma/client";
import { AppError } from "../lib/AppError.js";
import { logger } from "../lib/logger.js";

/**
 * A database uniqueness violation that reached here is a name or code
 * someone typed that is already taken — a person's mistake, not a fault.
 * Reported as a plain 409 rather than the generic "Something went wrong,
 * tell a manager this reference" a raw P2002 used to produce (2026-09-18:
 * that was how renaming a dish to an existing name failed on the live
 * install — a 500 with a reference number and no way to know what was
 * wrong).
 *
 * Services that can anticipate the clash still check first and raise their
 * own message naming the row already there, which is far more useful. This
 * is the floor under all of them, so no unique column anywhere can produce
 * an unexplained 500 again.
 */
function uniqueViolationMessage(err: Prisma.PrismaClientKnownRequestError): string {
  const target = err.meta?.target;
  const fields = Array.isArray(target) ? target.filter((f) => f !== "id") : [];
  const readable = fields
    .map((f) => String(f).replace(/Id$/, "").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase())
    .filter((f) => f !== "category");
  if (readable.length === 0) return "That already exists — please use a different value.";
  return `That ${readable.join(" and ")} is already taken — please use a different one.`;
}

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

  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
    logger.warn({ err, requestId, path: req.path }, "Unique constraint violation");
    return res.status(409).json({ error: { code: "CONFLICT", message: uniqueViolationMessage(err) } });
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
