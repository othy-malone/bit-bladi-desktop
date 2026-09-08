import { Router } from "express";
import { createWithdrawalSchema, voidWithdrawalSchema } from "@bit-bladi/validation";
import { ROLE_PERMISSIONS } from "@bit-bladi/types";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { validateBody } from "../middleware/validate.js";
import * as cashWithdrawalController from "../controllers/cashWithdrawalController.js";

const router = Router();
const canManage = requireRole(...ROLE_PERMISSIONS.MANAGE_CASH_WITHDRAWALS);

router.get("/", requireAuth, canManage, asyncHandler(cashWithdrawalController.listWithdrawalsHandler));
router.post(
  "/",
  requireAuth,
  canManage,
  validateBody(createWithdrawalSchema),
  asyncHandler(cashWithdrawalController.createWithdrawalHandler)
);
router.post(
  "/:id/void",
  requireAuth,
  canManage,
  validateBody(voidWithdrawalSchema),
  asyncHandler(cashWithdrawalController.voidWithdrawalHandler)
);

export default router;
