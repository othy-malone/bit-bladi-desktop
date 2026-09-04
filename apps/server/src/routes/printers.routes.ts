import { Router } from "express";
import { createPrinterSchema, updatePrinterSchema } from "@bit-bladi/validation";
import { ROLE_PERMISSIONS } from "@bit-bladi/types";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { validateBody } from "../middleware/validate.js";
import * as printerController from "../controllers/printerController.js";

const router = Router();
const canManagePrinters = requireRole(...ROLE_PERMISSIONS.MANAGE_PRINTERS);

router.get("/", requireAuth, canManagePrinters, asyncHandler(printerController.listPrintersHandler));
router.post(
  "/",
  requireAuth,
  canManagePrinters,
  validateBody(createPrinterSchema),
  asyncHandler(printerController.createPrinterHandler)
);
router.patch(
  "/:id",
  requireAuth,
  canManagePrinters,
  validateBody(updatePrinterSchema),
  asyncHandler(printerController.updatePrinterHandler)
);

export default router;
