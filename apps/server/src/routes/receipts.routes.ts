import { Router } from "express";
import { ROLE_PERMISSIONS } from "@bit-bladi/types";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import * as receiptController from "../controllers/receiptController.js";

const router = Router();
const canSettle = requireRole(...ROLE_PERMISSIONS.SETTLE_PAYMENT);

router.get("/:id/pdf", requireAuth, canSettle, asyncHandler(receiptController.getReceiptPdfHandler));
router.post("/:id/print", requireAuth, canSettle, asyncHandler(receiptController.printReceiptHandler));

export default router;
