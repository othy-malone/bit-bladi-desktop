-- AlterTable
ALTER TABLE "CashierShift" ADD COLUMN "cardCounted" DECIMAL;
ALTER TABLE "CashierShift" ADD COLUMN "mpesaPaybillCounted" DECIMAL;
ALTER TABLE "CashierShift" ADD COLUMN "mpesaPochiCounted" DECIMAL;
ALTER TABLE "CashierShift" ADD COLUMN "mpesaSendMoneyCounted" DECIMAL;

-- CreateTable
CREATE TABLE "PaymentDiscrepancy" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "billId" TEXT,
    "shiftId" TEXT,
    "waiterId" TEXT,
    "cashierId" TEXT,
    "methodCode" TEXT NOT NULL,
    "channel" TEXT,
    "expectedAmount" DECIMAL NOT NULL,
    "actualAmount" DECIMAL NOT NULL,
    "difference" DECIMAL NOT NULL,
    "accountability" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "createdById" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedById" TEXT,
    "resolvedAt" DATETIME,
    "resolutionReason" TEXT,
    "resolvedAccountability" TEXT,
    CONSTRAINT "PaymentDiscrepancy_billId_fkey" FOREIGN KEY ("billId") REFERENCES "Bill" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "PaymentDiscrepancy_shiftId_fkey" FOREIGN KEY ("shiftId") REFERENCES "CashierShift" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "PaymentDiscrepancy_waiterId_fkey" FOREIGN KEY ("waiterId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "PaymentDiscrepancy_cashierId_fkey" FOREIGN KEY ("cashierId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "PaymentDiscrepancy_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "PaymentDiscrepancy_resolvedById_fkey" FOREIGN KEY ("resolvedById") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_Payment" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "billId" TEXT NOT NULL,
    "methodId" TEXT NOT NULL,
    "amount" DECIMAL NOT NULL,
    "change" DECIMAL NOT NULL DEFAULT 0,
    "channel" TEXT,
    "reference" TEXT,
    "cashierId" TEXT NOT NULL,
    "confirmedById" TEXT,
    "confirmedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voidedAt" DATETIME,
    "voidedById" TEXT,
    "voidReason" TEXT,
    "idempotencyKey" TEXT,
    CONSTRAINT "Payment_billId_fkey" FOREIGN KEY ("billId") REFERENCES "Bill" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Payment_methodId_fkey" FOREIGN KEY ("methodId") REFERENCES "PaymentMethod" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Payment_cashierId_fkey" FOREIGN KEY ("cashierId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Payment_confirmedById_fkey" FOREIGN KEY ("confirmedById") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Payment_voidedById_fkey" FOREIGN KEY ("voidedById") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_Payment" ("amount", "billId", "cashierId", "change", "channel", "createdAt", "id", "idempotencyKey", "methodId", "reference", "voidReason", "voidedAt", "voidedById") SELECT "amount", "billId", "cashierId", "change", "channel", "createdAt", "id", "idempotencyKey", "methodId", "reference", "voidReason", "voidedAt", "voidedById" FROM "Payment";
DROP TABLE "Payment";
ALTER TABLE "new_Payment" RENAME TO "Payment";
CREATE UNIQUE INDEX "Payment_idempotencyKey_key" ON "Payment"("idempotencyKey");
CREATE INDEX "Payment_billId_idx" ON "Payment"("billId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE INDEX "PaymentDiscrepancy_status_idx" ON "PaymentDiscrepancy"("status");

-- CreateIndex
CREATE INDEX "PaymentDiscrepancy_waiterId_idx" ON "PaymentDiscrepancy"("waiterId");

-- CreateIndex
CREATE INDEX "PaymentDiscrepancy_cashierId_idx" ON "PaymentDiscrepancy"("cashierId");

-- CreateIndex
CREATE INDEX "PaymentDiscrepancy_shiftId_idx" ON "PaymentDiscrepancy"("shiftId");

-- CreateIndex
CREATE INDEX "PaymentDiscrepancy_billId_idx" ON "PaymentDiscrepancy"("billId");
