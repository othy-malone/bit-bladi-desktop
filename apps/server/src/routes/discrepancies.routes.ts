import { Router } from "express";
import { assignDiscrepancySchema, createDiscrepancySchema, resolveDiscrepancySchema } from "@bit-bladi/validation";
import { ROLE_PERMISSIONS } from "@bit-bladi/types";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { validateBody } from "../middleware/validate.js";
import * as discrepancyController from "../controllers/discrepancyController.js";

const router = Router();
// Raising, assigning, reviewing and resolving a discrepancy is a manager act.
const canReview = requireRole(...ROLE_PERMISSIONS.REVIEW_DISCREPANCY);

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
router.post(
  "/:id/resolve",
  requireAuth,
  canReview,
  validateBody(resolveDiscrepancySchema),
  asyncHandler(discrepancyController.resolveHandler)
);

export default router;
