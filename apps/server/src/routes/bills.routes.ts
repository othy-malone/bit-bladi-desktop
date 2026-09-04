import { Router } from "express";
import { createBillSchema } from "@bit-bladi/validation";
import { ROLE_PERMISSIONS } from "@bit-bladi/types";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { validateBody } from "../middleware/validate.js";
import * as billController from "../controllers/billController.js";

const router = Router();
const canSettle = requireRole(...ROLE_PERMISSIONS.SETTLE_PAYMENT);

router.post(
  "/",
  requireAuth,
  canSettle,
  validateBody(createBillSchema),
  asyncHandler(billController.createBillHandler)
);
router.get("/:id", requireAuth, canSettle, asyncHandler(billController.getBillHandler));

export default router;
