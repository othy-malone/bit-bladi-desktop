import { Router, raw } from "express";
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
router.delete("/items/:id", requireAuth, canManageMenu, asyncHandler(menuController.deleteMenuItemHandler));

// Raw image bytes, not JSON — scoped to just this route so the app-wide
// express.json() parser (which ignores non-JSON content types anyway) never
// has to reason about a 5 MB binary body. 5 MB comfortably covers a phone
// photo of a dish without inviting an accidentally-huge upload.
router.post(
  "/items/:id/image",
  requireAuth,
  canManageMenu,
  raw({ type: () => true, limit: "5mb" }),
  asyncHandler(menuController.uploadMenuItemImageHandler)
);
// Authenticated like every other binary response this app serves (PDFs) —
// same security model throughout, not a special case for images.
router.get("/items/:id/image", requireAuth, asyncHandler(menuController.getMenuItemImageHandler));
router.delete("/items/:id/image", requireAuth, canManageMenu, asyncHandler(menuController.deleteMenuItemImageHandler));

export default router;
