import { Router } from "express";
import { asyncHandler } from "../lib/asyncHandler.js";
import * as settingsController from "../controllers/settingsController.js";

const router = Router();

// Public and unauthenticated — same as /menu (§5, §8).
router.get("/", asyncHandler(settingsController.getSettingsHandler));

export default router;
