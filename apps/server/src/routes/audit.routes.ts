import { Router } from "express";
import { ROLE_PERMISSIONS } from "@bit-bladi/types";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import * as auditController from "../controllers/auditController.js";

const router = Router();

router.get(
  "/",
  requireAuth,
  requireRole(...ROLE_PERMISSIONS.VIEW_REPORTS),
  asyncHandler(auditController.listAuditLogsHandler)
);

export default router;
