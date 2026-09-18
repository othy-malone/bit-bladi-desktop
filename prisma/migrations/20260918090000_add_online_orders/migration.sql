-- Online ordering (2026-09-18).
--
-- Purely additive, and hand-written as ALTER TABLE ... ADD COLUMN rather
-- than generated, for the reason the two migrations before it give: Prisma's
-- RedefineTables strategy rebuilds a table by copying it, and SQLite drops a
-- rebuilt table's triggers with it. Nothing here rebuilds a table, so every
-- integrity guard from 20260911230000_integrity_guards survives — except the
-- two this migration deliberately replaces, below.
--
-- No existing row changes meaning: every RestaurantTable that already exists
-- becomes kind = 'DINE_IN', which is exactly what it always was.
--
-- Scope note: ONLINE is the only order type added. A takeaway is NOT an
-- order type — it is sold as ordinary menu items ("Take Away Chicken",
-- "Take Away Packaging") priced in Menu Management, which already flow
-- through the KOT, bill, receipt, stock and reconciliation like any other
-- item and need no schema of their own.

-- 1. How an order reached the restaurant: DINE_IN | ONLINE.
ALTER TABLE "RestaurantTable" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'DINE_IN';

-- 2. Optional online-order customer details. All nullable — an online order
--    with no name still goes through, like a walk-in table.
ALTER TABLE "TableSession" ADD COLUMN "customerName" TEXT;
ALTER TABLE "TableSession" ADD COLUMN "customerPhone" TEXT;
ALTER TABLE "TableSession" ADD COLUMN "deliveryAddress" TEXT;
ALTER TABLE "TableSession" ADD COLUMN "riderInfo" TEXT;
ALTER TABLE "TableSession" ADD COLUMN "deliveryNotes" TEXT;

-- 3. Online sales already paid on the delivery platform, frozen at day close
--    beside the three existing rail totals. Null on every day closed before
--    this existed, which reads correctly as "no online sales".
ALTER TABLE "BusinessDay" ADD COLUMN "onlineTotal" DECIMAL;

-- 4. The one controlled pseudo-table that carries online orders, and the
--    payment method for an order the customer already paid for on the
--    platform. Created here rather than only in the first-run seed because an
--    existing installation (which has users, so the first-run seed never runs
--    again) needs them too. INSERT OR IGNORE keys off the existing UNIQUE
--    columns, so re-running against a database that already has them is a
--    no-op and an operator's own table numbered "ONLINE" is never
--    overwritten. The server also upserts these lazily at startup
--    (bootstrap/onlineOrders.ts), which is what covers a test database built
--    with `prisma db push` instead of migrations.
INSERT OR IGNORE INTO "RestaurantTable" ("id", "number", "capacity", "status", "isActive", "kind", "createdAt", "updatedAt")
VALUES ('00000000-0000-4000-8000-000000000b01', 'ONLINE', 0, 'AVAILABLE', true, 'ONLINE', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);

INSERT OR IGNORE INTO "PaymentMethod" ("id", "code", "label", "isEnabled")
VALUES ('00000000-0000-4000-8000-000000000c01', 'ONLINE', 'Paid Online', true);

-- 5. Replace the one-open-session-per-table guard.
--
-- The original refused a second open TableSession on any table. That rule is
-- exactly right for a physical table and exactly wrong for the ONLINE
-- pseudo-table, whose whole purpose is to hold many open orders at once so
-- two simultaneous online orders never merge onto one bill. The replacement
-- keeps the guard byte-for-byte for DINE_IN and simply does not apply to
-- ONLINE. Same trigger names, so integrityGuards.test.ts still finds them.
DROP TRIGGER "TableSession_one_open_insert";
DROP TRIGGER "TableSession_one_open_update";

CREATE TRIGGER "TableSession_one_open_insert" BEFORE INSERT ON "TableSession"
WHEN NEW."closedAt" IS NULL
  AND (SELECT "kind" FROM "RestaurantTable" WHERE "id" = NEW."tableId") = 'DINE_IN'
  AND EXISTS (
    SELECT 1 FROM "TableSession" WHERE "tableId" = NEW."tableId" AND "closedAt" IS NULL
  )
BEGIN SELECT RAISE(ABORT, 'INTEGRITY: this table already has an open session'); END;

CREATE TRIGGER "TableSession_one_open_update" BEFORE UPDATE OF "closedAt", "tableId" ON "TableSession"
WHEN NEW."closedAt" IS NULL
  AND (SELECT "kind" FROM "RestaurantTable" WHERE "id" = NEW."tableId") = 'DINE_IN'
  AND EXISTS (
    SELECT 1 FROM "TableSession" WHERE "tableId" = NEW."tableId" AND "closedAt" IS NULL AND "id" <> NEW."id"
  )
BEGIN SELECT RAISE(ABORT, 'INTEGRITY: this table already has an open session'); END;

-- 6. kind is plain TEXT like every other "enum" column here, so it gets the
--    same kind of guard. Only the two real order types are accepted.
CREATE TRIGGER "RestaurantTable_kind_check_insert" BEFORE INSERT ON "RestaurantTable"
WHEN NEW."kind" NOT IN ('DINE_IN','ONLINE')
BEGIN SELECT RAISE(ABORT, 'INTEGRITY: invalid RestaurantTable.kind'); END;

CREATE TRIGGER "RestaurantTable_kind_check_update" BEFORE UPDATE OF "kind" ON "RestaurantTable"
WHEN NEW."kind" NOT IN ('DINE_IN','ONLINE')
BEGIN SELECT RAISE(ABORT, 'INTEGRITY: invalid RestaurantTable.kind'); END;
