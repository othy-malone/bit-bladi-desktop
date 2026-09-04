import { Router } from "express";
import rateLimit from "express-rate-limit";
import type { Request, Response } from "express";
import { loginSchema } from "@bit-bladi/validation";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireAuth } from "../middleware/auth.js";
import { validateBody } from "../middleware/validate.js";
import { env } from "../lib/env.js";
import * as authController from "../controllers/authController.js";

const router = Router();

// Matches errorHandler.ts's {error:{code,message}} shape — express-rate-limit's
// default handler sends a plain-text body that apiClient can't parse, which
// surfaced to staff as a generic "Request failed" instead of a clear message.
function loginRateLimitHandler(_req: Request, res: Response) {
  res.status(429).json({
    error: { code: "RATE_LIMITED", message: "Too many login attempts. Please wait 15 minutes and try again." },
  });
}

// A 4-digit PIN has only 10,000 combinations — much lower entropy than a
// password — so this is tighter than a typical login limiter. It only
// budgets actual wrong-PIN attempts (skipSuccessfulRequests): on a shared
// terminal, a dozen staff each successfully logging in across a shift must
// never itself exhaust the same budget meant to catch someone guessing.
// The dev-only higher ceiling just gives testing more headroom; brute-force
// protection in production still comes from the tight limit + not counting
// successes, not from this number.
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: env.NODE_ENV === "production" ? 10 : 200,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  handler: loginRateLimitHandler,
});

router.post("/login", loginLimiter, validateBody(loginSchema), asyncHandler(authController.loginHandler));
router.post("/refresh", asyncHandler(authController.refreshHandler));
router.post("/logout", asyncHandler(authController.logoutHandler));
router.get("/me", requireAuth, asyncHandler(authController.meHandler));

export default router;
