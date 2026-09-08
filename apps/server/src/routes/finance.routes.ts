import { Router } from "express";
import { ROLE_PERMISSIONS } from "@bit-bladi/types";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import * as financeController from "../controllers/financeController.js";

const router = Router();
const canView = requireRole(...ROLE_PERMISSIONS.VIEW_FINANCIALS);

router.get("/sales-analytics", requireAuth, canView, asyncHandler(financeController.salesAnalyticsHandler));
router.get("/expense-analytics", requireAuth, canView, asyncHandler(financeController.expenseAnalyticsHandler));
router.get("/payment-balances", requireAuth, canView, asyncHandler(financeController.paymentBalancesHandler));

export default router;
