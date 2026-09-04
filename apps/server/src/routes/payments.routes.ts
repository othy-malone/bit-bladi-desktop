import { Router } from "express";
import { recordPaymentSchema } from "@bit-bladi/validation";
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

export default router;
