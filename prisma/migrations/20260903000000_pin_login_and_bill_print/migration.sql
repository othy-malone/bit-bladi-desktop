-- AlterTable: replace password login with PIN login
ALTER TABLE "User" ADD COLUMN "pinHash" TEXT NOT NULL DEFAULT '';
ALTER TABLE "User" DROP COLUMN "passwordHash";

-- AlterTable: track the waiter's one-time pre-payment bill printout
ALTER TABLE "TableSession" ADD COLUMN "billPrintedAt" DATETIME;
ALTER TABLE "TableSession" ADD COLUMN "billPrintedById" TEXT;
