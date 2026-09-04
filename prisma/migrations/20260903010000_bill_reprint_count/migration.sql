-- AlterTable: track reprints of the waiter's pre-payment bill (mirrors Receipt.reprintCount)
ALTER TABLE "TableSession" ADD COLUMN "billReprintCount" INTEGER NOT NULL DEFAULT 0;
