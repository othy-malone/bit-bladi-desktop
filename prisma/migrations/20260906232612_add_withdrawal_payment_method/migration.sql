-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_CashWithdrawal" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "amount" DECIMAL NOT NULL,
    "paymentMethod" TEXT NOT NULL DEFAULT 'CASH',
    "reason" TEXT NOT NULL,
    "note" TEXT,
    "businessDayId" TEXT,
    "recordedById" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voidedAt" DATETIME,
    "voidedById" TEXT,
    "voidReason" TEXT,
    CONSTRAINT "CashWithdrawal_businessDayId_fkey" FOREIGN KEY ("businessDayId") REFERENCES "BusinessDay" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "CashWithdrawal_recordedById_fkey" FOREIGN KEY ("recordedById") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "CashWithdrawal_voidedById_fkey" FOREIGN KEY ("voidedById") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_CashWithdrawal" ("amount", "businessDayId", "createdAt", "id", "note", "reason", "recordedById", "voidReason", "voidedAt", "voidedById") SELECT "amount", "businessDayId", "createdAt", "id", "note", "reason", "recordedById", "voidReason", "voidedAt", "voidedById" FROM "CashWithdrawal";
DROP TABLE "CashWithdrawal";
ALTER TABLE "new_CashWithdrawal" RENAME TO "CashWithdrawal";
CREATE INDEX "CashWithdrawal_businessDayId_idx" ON "CashWithdrawal"("businessDayId");
CREATE INDEX "CashWithdrawal_createdAt_idx" ON "CashWithdrawal"("createdAt");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
