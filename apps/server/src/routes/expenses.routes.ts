import { Router } from "express";
import {
  createExpenseCategorySchema,
  createExpenseSchema,
  updateExpenseSchema,
  voidExpenseSchema,
} from "@bit-bladi/validation";
import { ROLE_PERMISSIONS } from "@bit-bladi/types";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { validateBody } from "../middleware/validate.js";
import * as expenseController from "../controllers/expenseController.js";

const router = Router();
const canManage = requireRole(...ROLE_PERMISSIONS.MANAGE_EXPENSES);

router.get("/categories", requireAuth, canManage, asyncHandler(expenseController.listCategoriesHandler));
router.post(
  "/categories",
  requireAuth,
  canManage,
  validateBody(createExpenseCategorySchema),
  asyncHandler(expenseController.createCategoryHandler)
);

router.get("/", requireAuth, canManage, asyncHandler(expenseController.listExpensesHandler));
router.post("/", requireAuth, canManage, validateBody(createExpenseSchema), asyncHandler(expenseController.createExpenseHandler));
router.patch(
  "/:id",
  requireAuth,
  canManage,
  validateBody(updateExpenseSchema),
  asyncHandler(expenseController.updateExpenseHandler)
);
router.post(
  "/:id/void",
  requireAuth,
  canManage,
  validateBody(voidExpenseSchema),
  asyncHandler(expenseController.voidExpenseHandler)
);

export default router;
