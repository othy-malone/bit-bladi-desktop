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
// Fixed paths must come before "/:id".
router.get("/pending-printed", requireAuth, canSettle, asyncHandler(billController.pendingPrintedHandler));
router.get(
  "/pending-printed/mine",
  requireAuth,
  requireRole(...ROLE_PERMISSIONS.CREATE_ORDER),
  asyncHandler(billController.myPendingPrintedHandler)
);
router.get(
  "/ledger",
  requireAuth,
  requireRole(...ROLE_PERMISSIONS.REVIEW_DISCREPANCY),
  asyncHandler(billController.ledgerHandler)
);
router.get("/:id", requireAuth, canSettle, asyncHandler(billController.getBillHandler));

export default router;
