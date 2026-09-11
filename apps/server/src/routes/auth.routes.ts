import { Router } from "express";
import rateLimit from "express-rate-limit";
import type { Request, Response } from "express";
import { changePinSchema, loginSchema, setupOwnerSchema } from "@bit-bladi/validation";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireAuth } from "../middleware/auth.js";
import { validateBody } from "../middleware/validate.js";
import { env } from "../lib/env.js";
import { lockoutMessage } from "../lib/loginProtection.js";
import { recordAuditLog } from "../services/auditService.js";
import * as authController from "../controllers/authController.js";

const router = Router();

const WINDOW_MS = 15 * 60 * 1000;

// Matches errorHandler.ts's {error:{code,message}} shape (express-rate-limit's
// default is plain text, which reached staff as a vague "Request failed").
// Says how long sign-in is paused, and that it reopens by itself — the
// window always expires, so one person can never lock the restaurant out
// for good. retryAfterSeconds lets the PIN screen show a countdown.
function loginRateLimitHandler(req: Request, res: Response) {
  const resetTime = (req as Request & { rateLimit?: { resetTime?: Date } }).rateLimit?.resetTime;
  const retryAfterSeconds = resetTime
    ? Math.max(1, Math.ceil((resetTime.getTime() - Date.now()) / 1000))
    : WINDOW_MS / 1000;
  void recordAuditLog({
    userId: null,
    action: "LOGIN_LOCKED",
    entityType: "Auth",
    entityId: "pin-login",
    newValue: { retryAfterSeconds },
    ip: req.ip,
    userAgent: req.headers["user-agent"],
  }).catch(() => undefined);
  res
    .status(429)
    .set("Retry-After", String(retryAfterSeconds))
    .json({ error: { code: "RATE_LIMITED", message: lockoutMessage(retryAfterSeconds), retryAfterSeconds } });
}

// A 4-digit PIN has only 10,000 combinations — much lower entropy than a
// password — so this is tighter than a typical login limiter. It only
// budgets actual wrong-PIN attempts (skipSuccessfulRequests): on a shared
// terminal, a dozen staff each successfully logging in across a shift must
// never itself exhaust the same budget meant to catch someone guessing.
// Wrong PINs are also slowed down one by one (lib/loginProtection.ts).
// The dev-only higher ceiling just gives testing more headroom.
const loginLimiter = rateLimit({
  windowMs: WINDOW_MS,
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
// Shares the login limiter: guessing the "current PIN" here is guessing a PIN.
router.post(
  "/change-pin",
  requireAuth,
  loginLimiter,
  validateBody(changePinSchema),
  asyncHandler(authController.changePinHandler)
);
router.get("/setup-status", asyncHandler(authController.setupStatusHandler));
router.post("/setup", loginLimiter, validateBody(setupOwnerSchema), asyncHandler(authController.setupHandler));

export default router;
