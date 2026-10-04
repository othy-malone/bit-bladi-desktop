import rateLimit from "express-rate-limit";
import type { Request, Response } from "express";

/**
 * Never counted against the general limiter. Signing in and out must always
 * get through — the PIN login has its own, much stricter wrong-PIN limiter
 * (auth.routes.ts) — and so must the two checks the sign-in screen makes
 * before it shows the PIN pad. On 2026-10-04 a Reports screen polling too
 * often used up the whole budget for the PC, and with it these routes too:
 * staff with the right PIN were told "Too many incorrect PINs".
 * Paths are relative to the /api/v1 mount (app.ts).
 */
const EXEMPT_PATHS = new Set(["/health", "/auth/login", "/auth/logout", "/auth/setup-status"]);

export function isExemptFromApiLimit(path: string): boolean {
  return EXEMPT_PATHS.has(path);
}

// express-rate-limit's default handler sends its `message` via res.send(),
// which for a plain string sets Content-Type: text/plain — the frontend's
// apiClient always expects {error:{code,message}} JSON and silently falls
// back to a generic "Request failed" when it can't parse the body. This
// handler keeps the limiter's response consistent with errorHandler.ts.
//
// Its own code, TOO_MANY_REQUESTS — never RATE_LIMITED, which the sign-in
// screen reads as "too many incorrect PINs" (the wrong-PIN lockout).
export function rateLimitHandler(req: Request, res: Response) {
  const resetTime = (req as Request & { rateLimit?: { resetTime?: Date } }).rateLimit?.resetTime;
  const retryAfterSeconds = resetTime ? Math.max(1, Math.ceil((resetTime.getTime() - Date.now()) / 1000)) : 60;
  res
    .status(429)
    .set("Retry-After", String(retryAfterSeconds))
    .json({
      error: {
        code: "TOO_MANY_REQUESTS",
        message: "This computer is sending the POS too many requests. Please wait a moment and try again.",
        retryAfterSeconds,
      },
    });
}

/**
 * General defense-in-depth limiter for all API traffic — the strict login
 * limiter (auth.routes.ts) handles brute-force specifically; this catches
 * runaway/abusive clients on everything else without getting in the way
 * of normal POS usage (a busy kitchen/cashier screen easily makes 10+
 * requests/minute per person). On the desktop every screen shares one
 * address, so this is a budget for the whole PC — screens that refresh
 * themselves must poll gently (managerQueries.ts: once a minute).
 */
export const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 600,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => isExemptFromApiLimit(req.path),
  handler: rateLimitHandler,
});
