import { Router } from "express";
import { decideRefundSchema, requestRefundSchema } from "@bit-bladi/validation";
import { ROLE_PERMISSIONS } from "@bit-bladi/types";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { validateBody } from "../middleware/validate.js";
import * as refundController from "../controllers/refundController.js";

const router = Router();
// REQUEST → manager APPROVE/REJECT → COMPLETE. A cashier can ask and can
// complete an approved one, but only a manager/owner can decide.
const canRequest = requireRole(...ROLE_PERMISSIONS.REQUEST_REFUND);
const canDecide = requireRole(...ROLE_PERMISSIONS.DECIDE_REFUND);

router.get("/", requireAuth, canDecide, asyncHandler(refundController.listHandler));
router.post("/", requireAuth, canRequest, validateBody(requestRefundSchema), asyncHandler(refundController.requestHandler));
router.post(
  "/:id/approve",
  requireAuth,
  canDecide,
  validateBody(decideRefundSchema),
  asyncHandler(refundController.approveHandler)
);
router.post(
  "/:id/reject",
  requireAuth,
  canDecide,
  validateBody(decideRefundSchema),
  asyncHandler(refundController.rejectHandler)
);
router.post("/:id/complete", requireAuth, canRequest, asyncHandler(refundController.completeHandler));

export default router;
