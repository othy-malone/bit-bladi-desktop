-- Integrity guards (production hardening M2, 2026-09-11).
--
-- The status/role columns are plain TEXT (SQLite has no enums), and SQLite
-- can't add a CHECK constraint to an existing table without rebuilding it —
-- which Prisma's schema language can't express either. So these guards are
-- triggers: they refuse an invalid status or role, an impossible payment
-- amount, or a second open session for the same table, whichever code path
-- tries it. Existing rows are not re-checked or changed.
--
-- NOTE for future migrations: if Prisma rebuilds one of these tables
-- ("RedefineTables"), SQLite drops that table's triggers.
-- apps/server/test/integrityGuards.test.ts builds a database from every
-- migration and fails if any guard is missing, so it can't go unnoticed.

CREATE TRIGGER "Order_status_check_insert" BEFORE INSERT ON "Order"
WHEN NEW."status" NOT IN ('DRAFT','SUBMITTED','PREPARING','READY','SERVED','PARTIALLY_PAID','PAID','CANCEL_REQUESTED','CANCELLED','VOIDED')
BEGIN SELECT RAISE(ABORT, 'INTEGRITY: invalid Order.status'); END;

CREATE TRIGGER "Order_status_check_update" BEFORE UPDATE OF "status" ON "Order"
WHEN NEW."status" NOT IN ('DRAFT','SUBMITTED','PREPARING','READY','SERVED','PARTIALLY_PAID','PAID','CANCEL_REQUESTED','CANCELLED','VOIDED')
BEGIN SELECT RAISE(ABORT, 'INTEGRITY: invalid Order.status'); END;

CREATE TRIGGER "Bill_status_check_insert" BEFORE INSERT ON "Bill"
WHEN NEW."status" NOT IN ('OPEN','PAID','VOIDED')
BEGIN SELECT RAISE(ABORT, 'INTEGRITY: invalid Bill.status'); END;

CREATE TRIGGER "Bill_status_check_update" BEFORE UPDATE OF "status" ON "Bill"
WHEN NEW."status" NOT IN ('OPEN','PAID','VOIDED')
BEGIN SELECT RAISE(ABORT, 'INTEGRITY: invalid Bill.status'); END;

CREATE TRIGGER "RestaurantTable_status_check_insert" BEFORE INSERT ON "RestaurantTable"
WHEN NEW."status" NOT IN ('AVAILABLE','OCCUPIED','RESERVED','NEEDS_ATTENTION')
BEGIN SELECT RAISE(ABORT, 'INTEGRITY: invalid RestaurantTable.status'); END;

CREATE TRIGGER "RestaurantTable_status_check_update" BEFORE UPDATE OF "status" ON "RestaurantTable"
WHEN NEW."status" NOT IN ('AVAILABLE','OCCUPIED','RESERVED','NEEDS_ATTENTION')
BEGIN SELECT RAISE(ABORT, 'INTEGRITY: invalid RestaurantTable.status'); END;

CREATE TRIGGER "KitchenOrder_status_check_insert" BEFORE INSERT ON "KitchenOrder"
WHEN NEW."status" NOT IN ('NEW','PREPARING','READY')
BEGIN SELECT RAISE(ABORT, 'INTEGRITY: invalid KitchenOrder.status'); END;

CREATE TRIGGER "KitchenOrder_status_check_update" BEFORE UPDATE OF "status" ON "KitchenOrder"
WHEN NEW."status" NOT IN ('NEW','PREPARING','READY')
BEGIN SELECT RAISE(ABORT, 'INTEGRITY: invalid KitchenOrder.status'); END;

CREATE TRIGGER "User_role_check_insert" BEFORE INSERT ON "User"
WHEN NEW."role" NOT IN ('OWNER','MANAGER','CASHIER','WAITER')
BEGIN SELECT RAISE(ABORT, 'INTEGRITY: invalid User.role'); END;

CREATE TRIGGER "User_role_check_update" BEFORE UPDATE OF "role" ON "User"
WHEN NEW."role" NOT IN ('OWNER','MANAGER','CASHIER','WAITER')
BEGIN SELECT RAISE(ABORT, 'INTEGRITY: invalid User.role'); END;

-- Money handed over must be positive; change can't be negative or more than was handed over.
CREATE TRIGGER "Payment_amount_check_insert" BEFORE INSERT ON "Payment"
WHEN NEW."amount" <= 0 OR NEW."change" < 0 OR NEW."change" > NEW."amount"
BEGIN SELECT RAISE(ABORT, 'INTEGRITY: invalid Payment amount/change'); END;

CREATE TRIGGER "Payment_amount_check_update" BEFORE UPDATE OF "amount", "change" ON "Payment"
WHEN NEW."amount" <= 0 OR NEW."change" < 0 OR NEW."change" > NEW."amount"
BEGIN SELECT RAISE(ABORT, 'INTEGRITY: invalid Payment amount/change'); END;

-- At most one open session per table.
CREATE TRIGGER "TableSession_one_open_insert" BEFORE INSERT ON "TableSession"
WHEN NEW."closedAt" IS NULL AND EXISTS (
  SELECT 1 FROM "TableSession" WHERE "tableId" = NEW."tableId" AND "closedAt" IS NULL
)
BEGIN SELECT RAISE(ABORT, 'INTEGRITY: this table already has an open session'); END;

CREATE TRIGGER "TableSession_one_open_update" BEFORE UPDATE OF "closedAt", "tableId" ON "TableSession"
WHEN NEW."closedAt" IS NULL AND EXISTS (
  SELECT 1 FROM "TableSession" WHERE "tableId" = NEW."tableId" AND "closedAt" IS NULL AND "id" <> NEW."id"
)
BEGIN SELECT RAISE(ABORT, 'INTEGRITY: this table already has an open session'); END;