-- DropIndex
DROP INDEX "Bill_tableSessionId_idx";

-- CreateIndex
CREATE UNIQUE INDEX "Bill_tableSessionId_key" ON "Bill"("tableSessionId");
