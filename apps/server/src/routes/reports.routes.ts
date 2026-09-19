import { Router } from "express";
import { ROLE_PERMISSIONS } from "@bit-bladi/types";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import * as reportController from "../controllers/reportController.js";

const router = Router();
const canView = requireRole(...ROLE_PERMISSIONS.VIEW_REPORTS);
const canViewDailySales = requireRole(...ROLE_PERMISSIONS.VIEW_DAILY_SALES);

router.get("/daily", requireAuth, canViewDailySales, asyncHandler(reportController.dailySummaryHandler));
router.get("/products", requireAuth, canView, asyncHandler(reportController.productReportHandler));
router.get("/staff", requireAuth, canView, asyncHandler(reportController.staffReportHandler));
router.get("/payments", requireAuth, canView, asyncHandler(reportController.paymentReportHandler));
router.get("/order-types", requireAuth, canView, asyncHandler(reportController.salesByOrderTypeHandler));
router.get(
  "/online-payments",
  requireAuth,
  canView,
  asyncHandler(reportController.onlinePaymentsByMethodHandler)
);
router.get("/cancellations", requireAuth, canView, asyncHandler(reportController.cancellationReportHandler));

export default router;
