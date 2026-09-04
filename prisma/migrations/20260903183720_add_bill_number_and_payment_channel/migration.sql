-- AlterTable
ALTER TABLE "Bill" ADD COLUMN "billNumber" INTEGER;

-- AlterTable
ALTER TABLE "Payment" ADD COLUMN "channel" TEXT;
ALTER TABLE "Payment" ADD COLUMN "reference" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Bill_billNumber_key" ON "Bill"("billNumber");
