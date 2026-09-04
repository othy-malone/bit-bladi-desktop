-- AlterTable
ALTER TABLE "CancellationRequest" ADD COLUMN "previousStatus" TEXT NOT NULL DEFAULT 'SUBMITTED';
