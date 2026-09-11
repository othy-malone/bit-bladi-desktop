import { Router } from "express";
import { openBusinessDaySchema, closeBusinessDaySchema } from "@bit-bladi/validation";
import { ROLE_PERMISSIONS } from "@bit-bladi/types";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { validateBody } from "../middleware/validate.js";
import * as businessDayController from "../controllers/businessDayController.js";

const router = Router();
const canManage = requireRole(...ROLE_PERMISSIONS.MANAGE_BUSINESS_DAY);

// Every signed-in role: the banner on every screen shows whether the day is open / overdue.
router.get("/status", requireAuth, asyncHandler(businessDayController.getStatusHandler));
router.get("/current", requireAuth, canManage, asyncHandler(businessDayController.getCurrentHandler));
router.get("/cash-balance", requireAuth, canManage, asyncHandler(businessDayController.getCashBalanceHandler));
router.post("/open", requireAuth, canManage, validateBody(openBusinessDaySchema), asyncHandler(businessDayController.openHandler));
router.post("/close", requireAuth, canManage, validateBody(closeBusinessDaySchema), asyncHandler(businessDayController.closeHandler));
router.get("/:id/pdf", requireAuth, canManage, asyncHandler(businessDayController.getPdfHandler));

export default router;
