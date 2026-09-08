-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_Printer" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "connectionType" TEXT NOT NULL DEFAULT 'NETWORK',
    "ip" TEXT,
    "port" INTEGER NOT NULL DEFAULT 9100,
    "windowsPrinterName" TEXT,
    "isEnabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO "new_Printer" ("createdAt", "id", "ip", "isEnabled", "name", "port", "type") SELECT "createdAt", "id", "ip", "isEnabled", "name", "port", "type" FROM "Printer";
DROP TABLE "Printer";
ALTER TABLE "new_Printer" RENAME TO "Printer";
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
