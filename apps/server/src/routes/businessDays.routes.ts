import { Router } from "express";
import { ROLE_PERMISSIONS } from "@bit-bladi/types";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import * as businessDayController from "../controllers/businessDayController.js";

const router = Router();
const canManage = requireRole(...ROLE_PERMISSIONS.MANAGE_BUSINESS_DAY);

router.get("/current", requireAuth, canManage, asyncHandler(businessDayController.getCurrentHandler));
router.post("/open", requireAuth, canManage, asyncHandler(businessDayController.openHandler));
router.post("/close", requireAuth, canManage, asyncHandler(businessDayController.closeHandler));
router.get("/:id/pdf", requireAuth, canManage, asyncHandler(businessDayController.getPdfHandler));

export default router;
