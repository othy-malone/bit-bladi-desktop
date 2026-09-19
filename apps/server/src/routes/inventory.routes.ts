import { Router } from "express";
import {
  createInventoryCategorySchema,
  createInventoryItemSchema,
  mergeInventoryItemSchema,
  recordInventoryTransactionSchema,
  updateInventoryItemSchema,
} from "@bit-bladi/validation";
import { ROLE_PERMISSIONS } from "@bit-bladi/types";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { validateBody } from "../middleware/validate.js";
import * as inventoryController from "../controllers/inventoryController.js";

const router = Router();
const canManage = requireRole(...ROLE_PERMISSIONS.MANAGE_INVENTORY);
// Permanently deleting a stock item is owner-only and irreversible — every
// reversible action above stays open to managers.
const canDelete = requireRole(...ROLE_PERMISSIONS.DELETE_INVENTORY_ITEM);

router.get("/categories", requireAuth, canManage, asyncHandler(inventoryController.listCategoriesHandler));
router.post(
  "/categories",
  requireAuth,
  canManage,
  validateBody(createInventoryCategorySchema),
  asyncHandler(inventoryController.createCategoryHandler)
);

router.get("/items", requireAuth, canManage, asyncHandler(inventoryController.listItemsHandler));
router.post(
  "/items",
  requireAuth,
  canManage,
  validateBody(createInventoryItemSchema),
  asyncHandler(inventoryController.createItemHandler)
);
router.patch(
  "/items/:id",
  requireAuth,
  canManage,
  validateBody(updateInventoryItemSchema),
  asyncHandler(inventoryController.updateItemHandler)
);
// The duplicate being folded away is the :id; the survivor is in the body
// (see mergeInventoryItemSchema) — the destructive half is the one in the URL.
router.post(
  "/items/:id/merge",
  requireAuth,
  canManage,
  validateBody(mergeInventoryItemSchema),
  asyncHandler(inventoryController.mergeItemHandler)
);
router.delete("/items/:id", requireAuth, canDelete, asyncHandler(inventoryController.deleteItemHandler));
router.post(
  "/items/:id/transactions",
  requireAuth,
  canManage,
  validateBody(recordInventoryTransactionSchema),
  asyncHandler(inventoryController.recordTransactionHandler)
);
router.get("/transactions", requireAuth, canManage, asyncHandler(inventoryController.listTransactionsHandler));

export default router;
