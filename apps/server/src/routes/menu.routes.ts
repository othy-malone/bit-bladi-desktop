import { Router } from "express";
import { createCategorySchema, createMenuItemSchema, updateMenuItemSchema } from "@bit-bladi/validation";
import { ROLE_PERMISSIONS } from "@bit-bladi/types";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { validateBody } from "../middleware/validate.js";
import * as menuController from "../controllers/menuController.js";

const router = Router();
const canManageMenu = requireRole(...ROLE_PERMISSIONS.MANAGE_MENU);

// Public and unauthenticated — the website reads the same endpoint (§5, §8).
router.get("/", asyncHandler(menuController.getMenuHandler));

router.get("/manage", requireAuth, canManageMenu, asyncHandler(menuController.getMenuForManagementHandler));
router.post(
  "/categories",
  requireAuth,
  canManageMenu,
  validateBody(createCategorySchema),
  asyncHandler(menuController.createCategoryHandler)
);
router.post(
  "/items",
  requireAuth,
  canManageMenu,
  validateBody(createMenuItemSchema),
  asyncHandler(menuController.createMenuItemHandler)
);
router.patch(
  "/items/:id",
  requireAuth,
  canManageMenu,
  validateBody(updateMenuItemSchema),
  asyncHandler(menuController.updateMenuItemHandler)
);

export default router;
