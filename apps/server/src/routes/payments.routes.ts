import { Router } from "express";
import { recordPaymentSchema, voidPaymentSchema } from "@bit-bladi/validation";
import { ROLE_PERMISSIONS } from "@bit-bladi/types";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { validateBody } from "../middleware/validate.js";
import * as paymentController from "../controllers/paymentController.js";

const router = Router();

router.post(
  "/",
  requireAuth,
  requireRole(...ROLE_PERMISSIONS.SETTLE_PAYMENT),
  validateBody(recordPaymentSchema),
  asyncHandler(paymentController.recordPaymentHandler)
);
// The to-do list of payments nobody has confirmed yet (M-Pesa/card unverified).
router.get(
  "/unconfirmed",
  requireAuth,
  requireRole(...ROLE_PERMISSIONS.CONFIRM_PAYMENT),
  asyncHandler(paymentController.listUnconfirmedHandler)
);
// Confirming the money arrived. The recorder can't confirm their own
// payment — paymentService.confirmPayment enforces that per payment.
router.post(
  "/:id/confirm",
  requireAuth,
  requireRole(...ROLE_PERMISSIONS.CONFIRM_PAYMENT),
  asyncHandler(paymentController.confirmPaymentHandler)
);
router.post(
  "/:id/void",
  requireAuth,
  requireRole(...ROLE_PERMISSIONS.VOID_PAYMENT),
  validateBody(voidPaymentSchema),
  asyncHandler(paymentController.voidPaymentHandler)
);

export default router;
