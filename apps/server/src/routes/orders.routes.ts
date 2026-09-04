import { Router } from "express";
import { createOrderSchema, requestCancellationSchema, applyDiscountSchema } from "@bit-bladi/validation";
import { ROLE_PERMISSIONS } from "@bit-bladi/types";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { validateBody } from "../middleware/validate.js";
import * as orderController from "../controllers/orderController.js";
import * as cancellationController from "../controllers/cancellationController.js";
import * as discountController from "../controllers/discountController.js";

const router = Router();

router.post(
  "/",
  requireAuth,
  requireRole(...ROLE_PERMISSIONS.CREATE_ORDER),
  validateBody(createOrderSchema),
  asyncHandler(orderController.createOrderHandler)
);

// Must come before "/:id" — otherwise Express would match "search" as an id.
router.get(
  "/search",
  requireAuth,
  requireRole(...ROLE_PERMISSIONS.SETTLE_PAYMENT),
  asyncHandler(orderController.searchOrderHandler)
);

router.get(
  "/:id",
  requireAuth,
  requireRole("OWNER", "MANAGER", "WAITER", "CASHIER"),
  asyncHandler(orderController.getOrderHandler)
);

router.post(
  "/:id/cancel-request",
  requireAuth,
  requireRole(...ROLE_PERMISSIONS.REQUEST_CANCELLATION),
  validateBody(requestCancellationSchema),
  asyncHandler(cancellationController.requestCancellationHandler)
);

router.post(
  "/:id/discount",
  requireAuth,
  requireRole(...ROLE_PERMISSIONS.APPLY_DISCOUNT),
  validateBody(applyDiscountSchema),
  asyncHandler(discountController.applyDiscountHandler)
);

export default router;
