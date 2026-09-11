import { Router } from "express";
import { ROLE_PERMISSIONS } from "@bit-bladi/types";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import * as backupController from "../controllers/backupController.js";

const router = Router();
const canManageBackup = requireRole(...ROLE_PERMISSIONS.MANAGE_BACKUP);

router.get("/status", requireAuth, canManageBackup, asyncHandler(backupController.backupStatusHandler));
router.get("/", requireAuth, canManageBackup, asyncHandler(backupController.listBackupsHandler));
router.post("/", requireAuth, canManageBackup, asyncHandler(backupController.createBackupHandler));

export default router;
