-- CreateTable
CREATE TABLE "BackupRun" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "trigger" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "startedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" DATETIME,
    "fileName" TEXT,
    "sizeBytes" INTEGER,
    "sha256" TEXT,
    "verified" BOOLEAN NOT NULL DEFAULT false,
    "error" TEXT,
    "copyStatus" TEXT NOT NULL DEFAULT 'NOT_CONFIGURED',
    "copyPath" TEXT,
    "copyError" TEXT
);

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
    "receiptPriceMode" TEXT NOT NULL DEFAULT 'LINE_TOTAL',
    "backupCopyDir" TEXT NOT NULL DEFAULT '',
    "idleLogoutMinutes" INTEGER NOT NULL DEFAULT 15,
    "businessDayWarnHours" INTEGER NOT NULL DEFAULT 18
);
INSERT INTO "new_RestaurantSettings" ("address", "hours", "id", "kotShowLogo", "name", "phone", "receiptPriceMode", "socials") SELECT "address", "hours", "id", "kotShowLogo", "name", "phone", "receiptPriceMode", "socials" FROM "RestaurantSettings";
DROP TABLE "RestaurantSettings";
ALTER TABLE "new_RestaurantSettings" RENAME TO "RestaurantSettings";
CREATE TABLE "new_User" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "pinHash" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "mustChangePin" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
INSERT INTO "new_User" ("createdAt", "email", "id", "isActive", "name", "pinHash", "role", "updatedAt") SELECT "createdAt", "email", "id", "isActive", "name", "pinHash", "role", "updatedAt" FROM "User";
DROP TABLE "User";
ALTER TABLE "new_User" RENAME TO "User";
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");
CREATE INDEX "User_role_idx" ON "User"("role");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE INDEX "BackupRun_startedAt_idx" ON "BackupRun"("startedAt");

-- CreateIndex
CREATE INDEX "BackupRun_status_idx" ON "BackupRun"("status");

