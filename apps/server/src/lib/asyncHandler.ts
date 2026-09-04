import type { NextFunction, Request, Response } from "express";

/** Express 4 doesn't catch rejected promises from async handlers — this forwards them to errorHandler. */
export function asyncHandler(fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>) {
  return (req: Request, res: Response, next: NextFunction) => {
    fn(req, res, next).catch(next);
  };
}
