-- AlterTable
ALTER TABLE "TableSession" ADD COLUMN "billNumber" INTEGER;

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_RestaurantSettings" (
    "id" TEXT NOT NULL PRIMARY KEY DEFAULT 'default',
    "name" TEXT NOT NULL DEFAULT 'Bit Bladi',
    "phone" TEXT NOT NULL DEFAULT '',
    "address" TEXT NOT NULL DEFAULT '',
    "hours" TEXT NOT NULL DEFAULT '{}',
    "socials" TEXT NOT NULL DEFAULT '{}',
    "kotShowLogo" BOOLEAN NOT NULL DEFAULT false,
    "receiptPriceMode" TEXT NOT NULL DEFAULT 'LINE_TOTAL'
);
INSERT INTO "new_RestaurantSettings" ("address", "hours", "id", "name", "phone", "socials") SELECT "address", "hours", "id", "name", "phone", "socials" FROM "RestaurantSettings";
DROP TABLE "RestaurantSettings";
ALTER TABLE "new_RestaurantSettings" RENAME TO "RestaurantSettings";
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE UNIQUE INDEX "TableSession_billNumber_key" ON "TableSession"("billNumber");

