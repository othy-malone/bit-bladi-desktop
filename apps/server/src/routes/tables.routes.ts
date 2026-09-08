import { Router } from "express";
import { createTableSchema, printBillSchema, updateTableSchema } from "@bit-bladi/validation";
import { ROLE_PERMISSIONS } from "@bit-bladi/types";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { validateBody } from "../middleware/validate.js";
import * as tableController from "../controllers/tableController.js";

const router = Router();

// Anyone floor-facing needs to see tables — kitchen doesn't.
const canViewTables = requireRole("OWNER", "MANAGER", "CASHIER", "WAITER");
// Printing the pre-payment bill is a waiter/floor action — same roles allowed to create orders.
const canPrintBill = requireRole(...ROLE_PERMISSIONS.CREATE_ORDER);
// Adding/removing tables changes the floor plan — owner only (§ narrower than MANAGE_MENU etc).
const canManageTables = requireRole(...ROLE_PERMISSIONS.MANAGE_TABLES);

router.get("/", requireAuth, canViewTables, asyncHandler(tableController.listTablesHandler));
router.get(
  "/manage",
  requireAuth,
  canManageTables,
  asyncHandler(tableController.listTablesForManagementHandler)
);
router.get("/:id", requireAuth, canViewTables, asyncHandler(tableController.getTableHandler));
router.post(
  "/:id/bill/print",
  requireAuth,
  canPrintBill,
  validateBody(printBillSchema),
  asyncHandler(tableController.printBillHandler)
);
router.post(
  "/",
  requireAuth,
  canManageTables,
  validateBody(createTableSchema),
  asyncHandler(tableController.createTableHandler)
);
router.patch(
  "/:id",
  requireAuth,
  canManageTables,
  validateBody(updateTableSchema),
  asyncHandler(tableController.updateTableHandler)
);

export default router;
