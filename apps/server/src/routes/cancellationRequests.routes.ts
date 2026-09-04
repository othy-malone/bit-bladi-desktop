import { Router } from "express";
import { ROLE_PERMISSIONS } from "@bit-bladi/types";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import * as cancellationController from "../controllers/cancellationController.js";

const router = Router();
const canDecide = requireRole(...ROLE_PERMISSIONS.DECIDE_CANCELLATION);

router.get("/", requireAuth, canDecide, asyncHandler(cancellationController.listPendingHandler));
router.get("/all", requireAuth, canDecide, asyncHandler(cancellationController.listAllHandler));
router.post("/:id/approve", requireAuth, canDecide, asyncHandler(cancellationController.approveHandler));
router.post("/:id/reject", requireAuth, canDecide, asyncHandler(cancellationController.rejectHandler));

export default router;
