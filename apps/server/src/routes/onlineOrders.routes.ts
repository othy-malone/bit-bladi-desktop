import { Router } from "express";
import { onlineOrderDetailsSchema, printBillSchema } from "@bit-bladi/validation";
import { ROLE_PERMISSIONS } from "@bit-bladi/types";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { validateBody } from "../middleware/validate.js";
import * as onlineOrderController from "../controllers/onlineOrderController.js";

/**
 * Online orders. Deliberately mirrors tables.routes.ts role for role — an
 * online order is a floor action, so it grants nobody anything they did not
 * already have on a table (§ security: adding an order type must not widen a
 * waiter's permissions).
 */
const router = Router();

const canViewOnlineOrders = requireRole("OWNER", "MANAGER", "CASHIER", "WAITER");
const canPrintBill = requireRole(...ROLE_PERMISSIONS.CREATE_ORDER);
const canEditOnlineOrder = requireRole(...ROLE_PERMISSIONS.CREATE_ORDER);

router.get("/", requireAuth, canViewOnlineOrders, asyncHandler(onlineOrderController.listOnlineOrdersHandler));
router.get(
  "/:sessionId",
  requireAuth,
  canViewOnlineOrders,
  asyncHandler(onlineOrderController.getOnlineOrderHandler)
);
router.patch(
  "/:sessionId",
  requireAuth,
  canEditOnlineOrder,
  validateBody(onlineOrderDetailsSchema),
  asyncHandler(onlineOrderController.updateOnlineOrderHandler)
);
router.post(
  "/:sessionId/bill/print",
  requireAuth,
  canPrintBill,
  validateBody(printBillSchema),
  asyncHandler(onlineOrderController.printOnlineOrderBillHandler)
);

export default router;
