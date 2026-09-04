import type { NextFunction, Request, Response } from "express";
import type { ZodSchema } from "zod";
import { AppError } from "../lib/AppError.js";

/** Validates req.body against a shared Zod schema from @bit-bladi/validation before it reaches a controller. */
export function validateBody(schema: ZodSchema) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const result = schema.safeParse(req.body);
    if (!result.success) {
      return next(
        AppError.badRequest(result.error.errors.map((e) => e.message).join(", ") || "Invalid request body")
      );
    }
    req.body = result.data;
    next();
  };
}
