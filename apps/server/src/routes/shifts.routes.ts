import { Router } from "express";
import { closeShiftSchema, openShiftSchema, overrideCloseShiftSchema } from "@bit-bladi/validation";
import { ROLE_PERMISSIONS } from "@bit-bladi/types";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { validateBody } from "../middleware/validate.js";
import * as shiftController from "../controllers/shiftController.js";

const router = Router();
// Opening/closing a shift is cashier-only (owner/manager never get an "Open
// Shift" prompt for themselves) — ownership beyond that ("your OWN shift")
// is enforced inside shiftService, not here (mirrors printers.routes.ts).
// Viewing a shift's balance/pending-bills/report is broader: a cashier
// views their own, owner/manager view any (for oversight and override).
const canRun = requireRole(...ROLE_PERMISSIONS.RUN_SHIFT);
const canView = requireRole(...ROLE_PERMISSIONS.VIEW_SHIFT);
const canOverride = requireRole(...ROLE_PERMISSIONS.OVERRIDE_SHIFT);
const canViewAll = requireRole(...ROLE_PERMISSIONS.VIEW_REPORTS);

router.get("/mine", requireAuth, canRun, asyncHandler(shiftController.getMineHandler));
router.get("/", requireAuth, canViewAll, asyncHandler(shiftController.listHandler));
router.post("/", requireAuth, canRun, validateBody(openShiftSchema), asyncHandler(shiftController.openHandler));

router.get("/:id/balance", requireAuth, canView, asyncHandler(shiftController.getBalanceHandler));
router.get("/:id/pending-bills", requireAuth, canView, asyncHandler(shiftController.getPendingBillsHandler));
router.post(
  "/:id/close",
  requireAuth,
  canRun,
  validateBody(closeShiftSchema),
  asyncHandler(shiftController.closeHandler)
);
router.post(
  "/:id/override-close",
  requireAuth,
  canOverride,
  validateBody(overrideCloseShiftSchema),
  asyncHandler(shiftController.overrideCloseHandler)
);
router.get("/:id/report", requireAuth, canView, asyncHandler(shiftController.getReportHandler));
router.get("/:id/report/pdf", requireAuth, canView, asyncHandler(shiftController.getReportPdfHandler));
router.post("/:id/report/print", requireAuth, canView, asyncHandler(shiftController.printReportHandler));

export default router;
