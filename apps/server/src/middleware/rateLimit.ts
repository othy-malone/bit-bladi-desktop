import rateLimit from "express-rate-limit";
import type { Request, Response } from "express";

// express-rate-limit's default handler sends its `message` via res.send(),
// which for a plain string sets Content-Type: text/plain — the frontend's
// apiClient always expects {error:{code,message}} JSON and silently falls
// back to a generic "Request failed" when it can't parse the body. This
// handler keeps the limiter's response consistent with errorHandler.ts.
function rateLimitHandler(_req: Request, res: Response) {
  res.status(429).json({
    error: { code: "RATE_LIMITED", message: "Too many requests. Please wait a few minutes and try again." },
  });
}

/**
 * General defense-in-depth limiter for all API traffic — the strict login
 * limiter (auth.routes.ts) handles brute-force specifically; this catches
 * runaway/abusive clients on everything else without getting in the way
 * of normal POS usage (a busy kitchen/cashier screen easily makes 10+
 * requests/minute per person).
 */
export const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 600,
  standardHeaders: true,
  legacyHeaders: false,
  handler: rateLimitHandler,
});
