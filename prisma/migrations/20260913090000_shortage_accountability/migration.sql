-- Shortage accountability workflow (2026-09-13).
--
-- Extends the existing PaymentDiscrepancy record rather than replacing it.
-- `status` (OPEN | RESOLVED) and `accountability` (WAITER | CASHIER |
-- UNASSIGNED) keep their exact current meaning — the shift-close gate,
-- /my-accountability and the reconciliation tests all depend on them. What
-- is new is `stage`, the finer workflow position, and ShortageAssignment,
-- which records responsibility as a *person and an amount* instead of a
-- role bucket, and allows several people to share one shortage.
--
-- Written by hand as ALTER TABLE ... ADD COLUMN rather than generated,
-- deliberately: Prisma's "RedefineTables" strategy rebuilds a table by
-- copying it, and SQLite drops a rebuilt table's triggers with it. The
-- integrity guards from 20260911230000 sit on Payment/Bill/Order/User/
-- TableSession/RestaurantTable/KitchenOrder — PaymentDiscrepancy has none
-- today, but ADD COLUMN is rebuild-free regardless and keeps it that way.
-- Every existing row keeps its data; the new columns are nullable or
-- defaulted.

-- Every shortage that already exists predates this workflow. They are left
-- at AWAITING_REVIEW so they surface in the manager's queue exactly like a
-- new one, rather than being back-dated into a stage nobody walked them
-- through.
ALTER TABLE "PaymentDiscrepancy" ADD COLUMN "stage" TEXT NOT NULL DEFAULT 'AWAITING_REVIEW';

ALTER TABLE "PaymentDiscrepancy" ADD COLUMN "reviewedById" TEXT REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "PaymentDiscrepancy" ADD COLUMN "reviewedAt" DATETIME;
ALTER TABLE "PaymentDiscrepancy" ADD COLUMN "postedById" TEXT REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "PaymentDiscrepancy" ADD COLUMN "postedAt" DATETIME;

CREATE INDEX "PaymentDiscrepancy_stage_idx" ON "PaymentDiscrepancy"("stage");

-- One person's share of one shortage. onDelete: Cascade matches the Prisma
-- schema: assignments have no meaning without their discrepancy, and a
-- discrepancy is never deleted in normal operation anyway.
CREATE TABLE "ShortageAssignment" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "discrepancyId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "amount" DECIMAL NOT NULL,
    "assignedById" TEXT NOT NULL,
    "assignedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reason" TEXT NOT NULL,
    "acknowledgedAt" DATETIME,
    "acknowledgedById" TEXT,
    CONSTRAINT "ShortageAssignment_discrepancyId_fkey" FOREIGN KEY ("discrepancyId") REFERENCES "PaymentDiscrepancy" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ShortageAssignment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "ShortageAssignment_assignedById_fkey" FOREIGN KEY ("assignedById") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "ShortageAssignment_acknowledgedById_fkey" FOREIGN KEY ("acknowledgedById") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- One row per person per shortage: changing someone's share replaces their
-- row rather than adding a second one, so a person's total is always the
-- single number on their row.
CREATE UNIQUE INDEX "ShortageAssignment_discrepancyId_userId_key" ON "ShortageAssignment"("discrepancyId", "userId");
CREATE INDEX "ShortageAssignment_discrepancyId_idx" ON "ShortageAssignment"("discrepancyId");
CREATE INDEX "ShortageAssignment_userId_idx" ON "ShortageAssignment"("userId");

-- Guards in the style of 20260911230000: the stage column is plain TEXT
-- (SQLite has no enums), so a typo in application code would otherwise
-- persist silently and strand a case in a stage no screen renders.
CREATE TRIGGER "PaymentDiscrepancy_stage_check_insert" BEFORE INSERT ON "PaymentDiscrepancy"
WHEN NEW."stage" NOT IN ('AWAITING_REVIEW','AWAITING_RESPONSIBILITY','AWAITING_SIGNATURE','AWAITING_APPROVAL','POSTED','OUTSTANDING','PARTIALLY_RECOVERED','RECOVERED','WRITTEN_OFF')
BEGIN SELECT RAISE(ABORT, 'INTEGRITY: invalid PaymentDiscrepancy.stage'); END;

CREATE TRIGGER "PaymentDiscrepancy_stage_check_update" BEFORE UPDATE OF "stage" ON "PaymentDiscrepancy"
WHEN NEW."stage" NOT IN ('AWAITING_REVIEW','AWAITING_RESPONSIBILITY','AWAITING_SIGNATURE','AWAITING_APPROVAL','POSTED','OUTSTANDING','PARTIALLY_RECOVERED','RECOVERED','WRITTEN_OFF')
BEGIN SELECT RAISE(ABORT, 'INTEGRITY: invalid PaymentDiscrepancy.stage'); END;

-- A share of a shortage is money someone owes: zero or negative is always a
-- mistake, and the "total must not exceed the shortage" rule is enforced in
-- the service where the shortage amount is known.
CREATE TRIGGER "ShortageAssignment_amount_check_insert" BEFORE INSERT ON "ShortageAssignment"
WHEN NEW."amount" <= 0
BEGIN SELECT RAISE(ABORT, 'INTEGRITY: ShortageAssignment.amount must be positive'); END;

CREATE TRIGGER "ShortageAssignment_amount_check_update" BEFORE UPDATE OF "amount" ON "ShortageAssignment"
WHEN NEW."amount" <= 0
BEGIN SELECT RAISE(ABORT, 'INTEGRITY: ShortageAssignment.amount must be positive'); END;
