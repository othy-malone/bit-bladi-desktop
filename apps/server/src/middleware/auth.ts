import type { NextFunction, Request, Response } from "express";
import { AppError } from "../lib/AppError.js";
import { verifyAccessToken } from "../lib/jwt.js";
import type { Role } from "@bit-bladi/types";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: { id: string; role: Role };
    }
  }
}

/** All a PIN-change-required session may reach (see requireAuth). */
const PIN_CHANGE_ROUTES = new Set(["/api/v1/auth/me", "/api/v1/auth/change-pin"]);

/**
 * Verifies the JWT on every protected route. The frontend hiding a button
 * is UX only — this middleware is the actual gate (§30).
 */
export function requireAuth(req: Request, _res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  const token = header?.startsWith("Bearer ") ? header.slice("Bearer ".length) : undefined;

  if (!token) {
    return next(AppError.unauthorized());
  }

  try {
    const payload = verifyAccessToken(token);
    // A session that signed in with a weak PIN (or one someone else set or
    // has seen) can do exactly one thing: choose a new PIN. Enforced here,
    // server-side, so skipping the POS screen and calling the API directly
    // gets nothing either.
    if (payload.pcr && !PIN_CHANGE_ROUTES.has(`${req.baseUrl}${req.path}`)) {
      return next(new AppError(403, "PIN_CHANGE_REQUIRED", "Choose a new PIN before continuing."));
    }
    req.user = { id: payload.sub, role: payload.role };
    next();
  } catch {
    next(AppError.unauthorized("Invalid or expired session"));
  }
}

/** Must run after requireAuth. Enforces RBAC per docs/ARCHITECTURE.md §6. */
export function requireRole(...roles: Role[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) {
      return next(AppError.unauthorized());
    }
    if (!roles.includes(req.user.role)) {
      return next(AppError.forbidden());
    }
    next();
  };
}
