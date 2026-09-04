import { Router } from "express";
import { ROLE_PERMISSIONS } from "@bit-bladi/types";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import * as kitchenController from "../controllers/kitchenController.js";

const router = Router();
const canRetryPrint = requireRole(...ROLE_PERMISSIONS.RETRY_KOT_PRINT);

// The kitchen has no screen or account (§7) — this is the only kitchen-order
// endpoint left, for the waiter to retry a KOT that failed to print.
router.post(
  "/orders/:id/retry-print",
  requireAuth,
  canRetryPrint,
  asyncHandler(kitchenController.retryPrintHandler)
);

export default router;
