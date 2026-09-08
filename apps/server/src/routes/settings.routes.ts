import { Router } from "express";
import { updateSettingsSchema } from "@bit-bladi/validation";
import { ROLE_PERMISSIONS } from "@bit-bladi/types";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { validateBody } from "../middleware/validate.js";
import * as settingsController from "../controllers/settingsController.js";

const router = Router();

// Public and unauthenticated — same as /menu (§5, §8).
router.get("/", asyncHandler(settingsController.getSettingsHandler));

router.patch(
  "/",
  requireAuth,
  requireRole(...ROLE_PERMISSIONS.MANAGE_SETTINGS),
  validateBody(updateSettingsSchema),
  asyncHandler(settingsController.updateSettingsHandler)
);

export default router;
