-- Shortage recovery and write-off (2026-09-13, commit 2 of 3).
--
-- Two new tables beside PaymentDiscrepancy. Additive only, hand-written as
-- CREATE TABLE rather than generated, for the same reason as the previous
-- migration: Prisma's RedefineTables strategy rebuilds tables by copying
-- them and SQLite drops a rebuilt table's triggers with it.
--
-- The financial separation this exists to enforce:
--
--   Revenue is computed from Payment rows alone — see
--   services/paymentTotals.moneyReceivedByMethod, which reads Payment and
--   RefundRequest and nothing else. ShortageRecovery is therefore
--   invisible to every sales, business-day and shift figure in the system,
--   which is exactly what a member of staff repaying a loss should be. A
--   customer finally settling their bill is the opposite case: it creates a
--   real Payment through the ordinary path and IS revenue, on the day the
--   money arrived, while the bill and its orders keep the business day they
--   were always on (Payment has no businessDayId; the date lives on
--   Order.businessDayId and is never rewritten).

CREATE TABLE "ShortageRecovery" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "discrepancyId" TEXT NOT NULL,
    "amount" DECIMAL NOT NULL,
    "source" TEXT NOT NULL,
    "methodCode" TEXT NOT NULL,
    "reference" TEXT,
    "note" TEXT,
    "paidByUserId" TEXT,
    "paymentId" TEXT,
    "receivedById" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ShortageRecovery_discrepancyId_fkey" FOREIGN KEY ("discrepancyId") REFERENCES "PaymentDiscrepancy" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ShortageRecovery_paidByUserId_fkey" FOREIGN KEY ("paidByUserId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "ShortageRecovery_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "ShortageRecovery_receivedById_fkey" FOREIGN KEY ("receivedById") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- One payment can only ever be counted once against a shortage. This is
-- the duplicate-recovery guard for the customer side, enforced by the
-- database rather than by a check the service could forget.
CREATE UNIQUE INDEX "ShortageRecovery_paymentId_key" ON "ShortageRecovery"("paymentId");
CREATE INDEX "ShortageRecovery_discrepancyId_idx" ON "ShortageRecovery"("discrepancyId");
CREATE INDEX "ShortageRecovery_paidByUserId_idx" ON "ShortageRecovery"("paidByUserId");
CREATE INDEX "ShortageRecovery_source_idx" ON "ShortageRecovery"("source");

CREATE TABLE "ShortageWriteOff" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "discrepancyId" TEXT NOT NULL,
    "amount" DECIMAL NOT NULL,
    "reason" TEXT NOT NULL,
    "authorizedById" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ShortageWriteOff_discrepancyId_fkey" FOREIGN KEY ("discrepancyId") REFERENCES "PaymentDiscrepancy" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ShortageWriteOff_authorizedById_fkey" FOREIGN KEY ("authorizedById") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "ShortageWriteOff_discrepancyId_idx" ON "ShortageWriteOff"("discrepancyId");

-- Guards in the style of 20260911230000 and 20260913090000. Money that
-- came back, or was written off, is always a positive amount: zero or
-- negative is a mistake in any caller, and a negative row would silently
-- inflate what is still owed. The "never more than what remains" rule
-- needs the shortage total and lives in the service.
CREATE TRIGGER "ShortageRecovery_amount_check_insert" BEFORE INSERT ON "ShortageRecovery"
WHEN NEW."amount" <= 0
BEGIN SELECT RAISE(ABORT, 'INTEGRITY: ShortageRecovery.amount must be positive'); END;

CREATE TRIGGER "ShortageRecovery_amount_check_update" BEFORE UPDATE OF "amount" ON "ShortageRecovery"
WHEN NEW."amount" <= 0
BEGIN SELECT RAISE(ABORT, 'INTEGRITY: ShortageRecovery.amount must be positive'); END;

CREATE TRIGGER "ShortageRecovery_source_check_insert" BEFORE INSERT ON "ShortageRecovery"
WHEN NEW."source" NOT IN ('CUSTOMER','RESPONSIBLE_PERSON')
BEGIN SELECT RAISE(ABORT, 'INTEGRITY: invalid ShortageRecovery.source'); END;

CREATE TRIGGER "ShortageRecovery_source_check_update" BEFORE UPDATE OF "source" ON "ShortageRecovery"
WHEN NEW."source" NOT IN ('CUSTOMER','RESPONSIBLE_PERSON')
BEGIN SELECT RAISE(ABORT, 'INTEGRITY: invalid ShortageRecovery.source'); END;

CREATE TRIGGER "ShortageWriteOff_amount_check_insert" BEFORE INSERT ON "ShortageWriteOff"
WHEN NEW."amount" <= 0
BEGIN SELECT RAISE(ABORT, 'INTEGRITY: ShortageWriteOff.amount must be positive'); END;

CREATE TRIGGER "ShortageWriteOff_amount_check_update" BEFORE UPDATE OF "amount" ON "ShortageWriteOff"
BEGIN SELECT RAISE(ABORT, 'INTEGRITY: a write-off amount is never edited'); END;
