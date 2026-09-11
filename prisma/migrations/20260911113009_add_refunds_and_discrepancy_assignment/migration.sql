-- CreateTable
CREATE TABLE "RefundRequest" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "paymentId" TEXT NOT NULL,
    "billId" TEXT NOT NULL,
    "amount" DECIMAL NOT NULL,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "requestedById" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedById" TEXT,
    "decidedAt" DATETIME,
    "decisionReason" TEXT,
    "completedById" TEXT,
    "completedAt" DATETIME,
    CONSTRAINT "RefundRequest_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "RefundRequest_billId_fkey" FOREIGN KEY ("billId") REFERENCES "Bill" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "RefundRequest_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "RefundRequest_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "RefundRequest_completedById_fkey" FOREIGN KEY ("completedById") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_PaymentDiscrepancy" (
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
    "assignedById" TEXT,
    "assignedAt" DATETIME,
    "assignmentReason" TEXT,
    CONSTRAINT "PaymentDiscrepancy_billId_fkey" FOREIGN KEY ("billId") REFERENCES "Bill" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "PaymentDiscrepancy_shiftId_fkey" FOREIGN KEY ("shiftId") REFERENCES "CashierShift" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "PaymentDiscrepancy_waiterId_fkey" FOREIGN KEY ("waiterId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "PaymentDiscrepancy_cashierId_fkey" FOREIGN KEY ("cashierId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "PaymentDiscrepancy_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "PaymentDiscrepancy_resolvedById_fkey" FOREIGN KEY ("resolvedById") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "PaymentDiscrepancy_assignedById_fkey" FOREIGN KEY ("assignedById") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_PaymentDiscrepancy" ("accountability", "actualAmount", "billId", "cashierId", "channel", "createdAt", "createdById", "difference", "expectedAmount", "id", "methodCode", "reason", "resolutionReason", "resolvedAccountability", "resolvedAt", "resolvedById", "shiftId", "status", "waiterId") SELECT "accountability", "actualAmount", "billId", "cashierId", "channel", "createdAt", "createdById", "difference", "expectedAmount", "id", "methodCode", "reason", "resolutionReason", "resolvedAccountability", "resolvedAt", "resolvedById", "shiftId", "status", "waiterId" FROM "PaymentDiscrepancy";
DROP TABLE "PaymentDiscrepancy";
ALTER TABLE "new_PaymentDiscrepancy" RENAME TO "PaymentDiscrepancy";
CREATE INDEX "PaymentDiscrepancy_status_idx" ON "PaymentDiscrepancy"("status");
CREATE INDEX "PaymentDiscrepancy_waiterId_idx" ON "PaymentDiscrepancy"("waiterId");
CREATE INDEX "PaymentDiscrepancy_cashierId_idx" ON "PaymentDiscrepancy"("cashierId");
CREATE INDEX "PaymentDiscrepancy_shiftId_idx" ON "PaymentDiscrepancy"("shiftId");
CREATE INDEX "PaymentDiscrepancy_billId_idx" ON "PaymentDiscrepancy"("billId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE INDEX "RefundRequest_status_idx" ON "RefundRequest"("status");

-- CreateIndex
CREATE INDEX "RefundRequest_paymentId_idx" ON "RefundRequest"("paymentId");

-- CreateIndex
CREATE INDEX "RefundRequest_billId_idx" ON "RefundRequest"("billId");

-- CreateIndex
CREATE INDEX "RefundRequest_completedById_idx" ON "RefundRequest"("completedById");
