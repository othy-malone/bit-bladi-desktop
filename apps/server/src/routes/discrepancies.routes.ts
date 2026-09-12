import { Router } from "express";
import {
  acknowledgeShortageSchema,
  approveShortageSchema,
  assignDiscrepancySchema,
  assignResponsibilitySchema,
  createDiscrepancySchema,
  resolveDiscrepancySchema,
} from "@bit-bladi/validation";
import { ROLE_PERMISSIONS } from "@bit-bladi/types";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { validateBody } from "../middleware/validate.js";
import * as discrepancyController from "../controllers/discrepancyController.js";

const router = Router();
// Raising, assigning, reviewing and resolving a discrepancy is a manager act.
const canReview = requireRole(...ROLE_PERMISSIONS.REVIEW_DISCREPANCY);
// Signing for a share is open to any member of staff, because anyone can
// be held responsible. Whose share you may sign for is decided in the
// service, not here — a role list cannot express "your own".
const canAcknowledge = requireRole(...ROLE_PERMISSIONS.ACKNOWLEDGE_ACCOUNTABILITY);
const canApprove = requireRole(...ROLE_PERMISSIONS.APPROVE_ACCOUNTABILITY);

/**
 * A staff member's own accountability view. Must come before "/:id"-style
 * routes and is deliberately open to any signed-in staff member, because
 * it only ever returns the caller's own rows (see listMineHandler).
 */
router.get("/mine", requireAuth, asyncHandler(discrepancyController.listMineHandler));

router.get("/", requireAuth, canReview, asyncHandler(discrepancyController.listHandler));
router.post(
  "/",
  requireAuth,
  canReview,
  validateBody(createDiscrepancySchema),
  asyncHandler(discrepancyController.createHandler)
);
router.post(
  "/:id/assign",
  requireAuth,
  canReview,
  validateBody(assignDiscrepancySchema),
  asyncHandler(discrepancyController.assignHandler)
);
// ── Shortage accountability workflow ─────────────────────────────────
router.post("/:id/review", requireAuth, canReview, asyncHandler(discrepancyController.reviewHandler));
router.post(
  "/:id/responsibility",
  requireAuth,
  canReview,
  validateBody(assignResponsibilitySchema),
  asyncHandler(discrepancyController.assignResponsibilityHandler)
);
router.post(
  "/:id/acknowledge",
  requireAuth,
  canAcknowledge,
  validateBody(acknowledgeShortageSchema),
  asyncHandler(discrepancyController.acknowledgeHandler)
);
router.post(
  "/:id/approve",
  requireAuth,
  canApprove,
  validateBody(approveShortageSchema),
  asyncHandler(discrepancyController.approveHandler)
);

router.post(
  "/:id/resolve",
  requireAuth,
  canReview,
  validateBody(resolveDiscrepancySchema),
  asyncHandler(discrepancyController.resolveHandler)
);

export default router;
