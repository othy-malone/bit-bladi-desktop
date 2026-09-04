import { Router } from "express";
import { ROLE_PERMISSIONS } from "@bit-bladi/types";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import * as tableController from "../controllers/tableController.js";

const router = Router();

// Anyone floor-facing needs to see tables — kitchen doesn't.
const canViewTables = requireRole("OWNER", "MANAGER", "CASHIER", "WAITER");
// Printing the pre-payment bill is a waiter/floor action — same roles allowed to create orders.
const canPrintBill = requireRole(...ROLE_PERMISSIONS.CREATE_ORDER);

router.get("/", requireAuth, canViewTables, asyncHandler(tableController.listTablesHandler));
router.get("/:id", requireAuth, canViewTables, asyncHandler(tableController.getTableHandler));
router.post("/:id/bill/print", requireAuth, canPrintBill, asyncHandler(tableController.printBillHandler));

export default router;
