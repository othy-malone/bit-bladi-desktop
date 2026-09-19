-- Deleting a dish that has already been ordered (2026-09-19).
--
-- OrderItem.menuItemId was NOT NULL with ON DELETE RESTRICT, which is the
-- only reason a dish with order history could never be removed: the row had
-- to stay alive purely to satisfy the foreign key. It becomes nullable with
-- ON DELETE SET NULL, so deleting the dish clears the link and leaves the
-- order line itself untouched.
--
-- Nothing is lost. An order line carries its own nameSnapshot and
-- priceSnapshot, and those — never this relation — are what every receipt,
-- bill, KOT, product report and API response renders. A grep of the server
-- finds no read through OrderItem.menuItem at all.
--
-- This one DOES rebuild its table, unlike every migration before it: SQLite
-- cannot relax a column to nullable or change a foreign key's action in
-- place. That is safe here specifically because OrderItem carries no
-- triggers — the integrity guards of 20260911230000 are on Order, Bill,
-- RestaurantTable, KitchenOrder, User, Payment, TableSession and the
-- shortage tables, none of them this one — so there is nothing for the
-- rebuild to silently drop. Its single index is recreated below, and
-- integrityGuards.test.ts re-checks every trigger against a database built
-- from all of these migrations.
--
-- Written as an explicit copy rather than left to Prisma's RedefineTables so
-- the column list, the foreign keys and the index are all visible here.

PRAGMA foreign_keys=OFF;

CREATE TABLE "new_OrderItem" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orderId" TEXT NOT NULL,
    "menuItemId" TEXT,
    "nameSnapshot" TEXT NOT NULL,
    "priceSnapshot" DECIMAL NOT NULL,
    "quantity" INTEGER NOT NULL,
    "notes" TEXT,
    CONSTRAINT "OrderItem_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "OrderItem_menuItemId_fkey" FOREIGN KEY ("menuItemId") REFERENCES "MenuItem" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

INSERT INTO "new_OrderItem" ("id", "orderId", "menuItemId", "nameSnapshot", "priceSnapshot", "quantity", "notes")
SELECT "id", "orderId", "menuItemId", "nameSnapshot", "priceSnapshot", "quantity", "notes" FROM "OrderItem";

DROP TABLE "OrderItem";
ALTER TABLE "new_OrderItem" RENAME TO "OrderItem";

CREATE INDEX "OrderItem_orderId_idx" ON "OrderItem"("orderId");

PRAGMA foreign_key_check;
PRAGMA foreign_keys=ON;
