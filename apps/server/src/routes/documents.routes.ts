import { Router } from "express";
import { ROLE_PERMISSIONS } from "@bit-bladi/types";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import * as documentController from "../controllers/documentController.js";

/**
 * Read-only previews of the three printed documents. Each is visible to
 * exactly the roles that can already print it — nothing here widens access.
 */
const router = Router();

// Receipts: whoever settles payments (same as the receipt PDF/print routes).
router.get(
  "/receipts/:receiptId",
  requireAuth,
  requireRole(...ROLE_PERMISSIONS.SETTLE_PAYMENT),
  asyncHandler(documentController.getReceiptDocumentHandler)
);
// Bills: everyone floor-facing who can see the table (waiter prints it, cashier settles it).
router.get(
  "/bills/table/:tableId",
  requireAuth,
  requireRole("OWNER", "MANAGER", "CASHIER", "WAITER"),
  asyncHandler(documentController.getBillDocumentHandler)
);
// The same bill preview for one online order, same roles.
router.get(
  "/bills/session/:sessionId",
  requireAuth,
  requireRole("OWNER", "MANAGER", "CASHIER", "WAITER"),
  asyncHandler(documentController.getSessionBillDocumentHandler)
);
// The shortage/accountability form: whoever can print it (the cashier
// prints it, a manager reprints it for the meeting).
router.get(
  "/accountability/:discrepancyId",
  requireAuth,
  requireRole(...ROLE_PERMISSIONS.PRINT_ACCOUNTABILITY),
  asyncHandler(documentController.getAccountabilityDocumentHandler)
);
// KOTs: whoever can send/reprint them (RETRY_KOT_PRINT).
router.get(
  "/kots/:kitchenOrderId",
  requireAuth,
  requireRole(...ROLE_PERMISSIONS.RETRY_KOT_PRINT),
  asyncHandler(documentController.getKotDocumentHandler)
);

export default router;
