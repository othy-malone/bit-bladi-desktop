-- CreateTable
CREATE TABLE "CashierShift" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shiftNumber" INTEGER NOT NULL,
    "businessDayId" TEXT NOT NULL,
    "cashierId" TEXT NOT NULL,
    "openedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "openingCash" DECIMAL NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "closedAt" DATETIME,
    "cashCounted" DECIMAL,
    "cashDifference" DECIMAL,
    "closedById" TEXT,
    "isOverride" BOOLEAN NOT NULL DEFAULT false,
    "overrideReason" TEXT,
    "overrideById" TEXT,
    "overrideAt" DATETIME,
    "reportPrintedAt" DATETIME,
    "reportPrintFailedAt" DATETIME,
    CONSTRAINT "CashierShift_businessDayId_fkey" FOREIGN KEY ("businessDayId") REFERENCES "BusinessDay" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "CashierShift_cashierId_fkey" FOREIGN KEY ("cashierId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "CashierShift_closedById_fkey" FOREIGN KEY ("closedById") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "CashierShift_overrideById_fkey" FOREIGN KEY ("overrideById") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "CashierShift_shiftNumber_key" ON "CashierShift"("shiftNumber");

-- CreateIndex
CREATE INDEX "CashierShift_cashierId_idx" ON "CashierShift"("cashierId");

-- CreateIndex
CREATE INDEX "CashierShift_businessDayId_idx" ON "CashierShift"("businessDayId");

-- CreateIndex
CREATE INDEX "CashierShift_status_idx" ON "CashierShift"("status");
