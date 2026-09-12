#!/usr/bin/env node
// Bit Bladi — clear the sales/order/payment history for a fresh start.
//
// Written 2026-09-12 for the restaurant's own request to reopen on v0.3.0
// with KES 0 sales. No such procedure existed; the target state below is
// derived from bootstrap/firstRunSeed.ts (what a genuinely fresh install
// produces), not invented.
//
// WHAT IT CLEARS: orders and their items, kitchen tickets, bills, payments,
// receipts, discounts, cancellation requests, table sessions, cashier
// shifts, business days, expenses, cash withdrawals, refund requests,
// payment discrepancies, the SALE/SALE_REVERSED half of the stock ledger,
// and refresh tokens.
//
// WHAT IT NEVER TOUCHES: users, menu, recipes, stock items and their
// quantities, manual stock movements, printers, settings, payment methods,
// expense categories, the audit log, and _prisma_migrations.
//
// Physical stock quantities (InventoryItem.quantityOnHand) are deliberately
// left exactly as they are. The food that was sold was really eaten; adding
// it back would overstate the shelves. Each affected item instead gets one
// ADJUSTMENT row marking where its sales history was cleared.
//
// Every foreign key in this schema is ON DELETE RESTRICT and enforcement is
// switched on below, so a wrong deletion order aborts the whole transaction
// rather than silently orphaning rows. The order here is the one the FK
// graph allows: children before parents.
//
//   node scripts/reset-sales.mjs <path-to.db>            # dry run, prints the plan
//   node scripts/reset-sales.mjs <path-to.db> --confirm  # actually does it
//
// Take a backup first. The POS must be closed — SQLite will let a second
// connection write while the app holds the file, but the running app would
// then be showing state that no longer exists.

import { DatabaseSync } from "node:sqlite";
import { argv, exit } from "node:process";

const dbPath = argv[2];
const confirmed = argv.includes("--confirm");

if (!dbPath) {
  console.error("Usage: node scripts/reset-sales.mjs <path-to.db> [--confirm]");
  exit(1);
}

// Counter values a fresh install starts from (firstRunSeed.ts). Applied
// only with --reset-counters: by default the counters are left running, so
// a number that has already been printed on a ticket is never reused.
const FRESH_COUNTERS = { order_number: 1000, receipt_number: 5000, bill_number: 0, shift_number: 0 };
const resetCounters = argv.includes("--reset-counters");

/**
 * Deleted top to bottom. Each entry is (table, where) — a null `where`
 * means the whole table. Order is dictated by the RESTRICT foreign keys;
 * do not reorder without re-checking PRAGMA foreign_key_list.
 */
const DELETIONS = [
  ["Receipt", null], // → Payment
  ["RefundRequest", null], // → Bill, Payment
  ["PaymentDiscrepancy", null], // → Bill, CashierShift
  ["Payment", null], // → Bill
  ["BillOrder", null], // → Order, Bill
  ["Bill", null], // → TableSession
  ["Discount", null], // → Order
  ["CancellationRequest", null], // → Order
  ["KitchenOrderItem", null], // → KitchenOrder
  ["KitchenOrder", null], // → Order
  ["OrderItemModifier", null], // → OrderItem
  ["OrderItem", null], // → Order
  // Must go BEFORE Order: this FK is ON DELETE SET NULL, so deleting orders
  // first would leave these rows behind as orphans with a null orderId,
  // indistinguishable from a manually recorded movement.
  ["InventoryTransaction", "type IN ('SALE','SALE_REVERSED')"],
  ["Order", null], // → BusinessDay, TableSession
  ["TableSession", null], // → RestaurantTable
  ["CashierShift", null], // → BusinessDay
  ["Expense", null], // → BusinessDay (SET NULL), ExpenseCategory
  ["CashWithdrawal", null], // → BusinessDay (SET NULL)
  ["BusinessDay", null],
  ["RefreshToken", null], // signs everyone out; not sales data, just stale sessions
];

/** Read row by row rather than trusting a count — this is the report's evidence. */
const countOf = (db, table, where) =>
  db.prepare(`SELECT COUNT(*) c FROM "${table}"${where ? ` WHERE ${where}` : ""}`).get().c;

const db = new DatabaseSync(dbPath);
db.exec("PRAGMA foreign_keys = ON");

console.log(`Bit Bladi — sales reset\n${dbPath}\n${"=".repeat(70)}`);
const integrity = db.prepare("PRAGMA integrity_check").get().integrity_check;
if (integrity !== "ok") {
  console.error(`Refusing to run: PRAGMA integrity_check says "${integrity}"`);
  exit(1);
}

// The stock items whose sales history is about to be removed, and how much
// those sales took off the shelf in net terms. Captured before anything is
// deleted, because it is what the marker rows are written from.
const soldPerItem = db
  .prepare(
    `SELECT inventoryItemId AS id,
            SUM(CASE WHEN type = 'SALE' THEN quantity ELSE -quantity END) AS net
     FROM InventoryTransaction
     WHERE type IN ('SALE','SALE_REVERSED')
     GROUP BY inventoryItemId
     HAVING net > 0`
  )
  .all();

console.log("\nBEFORE");
const before = {};
for (const [table, where] of DELETIONS) {
  before[table + (where ?? "")] = countOf(db, table, where);
  console.log(`  ${(table + (where ? " (sale rows)" : "")).padEnd(28)} ${before[table + (where ?? "")]}`);
}
console.log(`\n  stock items with sales history: ${soldPerItem.length}`);
console.log(`  counters: ${resetCounters ? "will reset to fresh-install values" : "left running (no printed number reused)"}`);

if (!confirmed) {
  console.log("\nDry run — nothing written. Re-run with --confirm to apply.");
  db.close();
  exit(0);
}

// One transaction: either the whole reset lands or none of it does.
db.exec("BEGIN IMMEDIATE");
try {
  for (const [table, where] of DELETIONS) {
    db.prepare(`DELETE FROM "${table}"${where ? ` WHERE ${where}` : ""}`).run();
  }

  // The marker rows. Written straight to the table rather than through
  // inventoryService.recordTransaction precisely because that function
  // would move quantityOnHand — which must not change. Note that this
  // schema stores no direction for an ADJUSTMENT (only type + a positive
  // quantity), so the note carries the meaning, as it does for the
  // adjustments already in this database.
  const owner = db.prepare("SELECT id FROM User WHERE role = 'OWNER' ORDER BY createdAt LIMIT 1").get();
  if (!owner) throw new Error("No OWNER account to attribute the stock marker rows to");

  const insertMarker = db.prepare(
    `INSERT INTO InventoryTransaction (id, inventoryItemId, type, quantity, note, userId, orderId, createdAt)
     VALUES (?, ?, 'ADJUSTMENT', ?, 'Opening balance at sales reset', ?, NULL, ?)`
  );
  const now = Date.now();
  for (const row of soldPerItem) {
    insertMarker.run(crypto.randomUUID(), row.id, row.net, owner.id, now);
  }

  // Sessions are gone, so no table can still be occupied by one.
  db.prepare("UPDATE RestaurantTable SET status = 'AVAILABLE' WHERE status <> 'AVAILABLE'").run();

  if (resetCounters) {
    for (const [key, value] of Object.entries(FRESH_COUNTERS)) {
      db.prepare("UPDATE Counter SET value = ? WHERE key = ?").run(value, key);
    }
  }

  db.exec("COMMIT");
} catch (err) {
  db.exec("ROLLBACK");
  console.error("\nRolled back — nothing was changed:", err.message);
  db.close();
  exit(1);
}

console.log("\nAFTER");
for (const [table, where] of DELETIONS) {
  console.log(`  ${(table + (where ? " (sale rows)" : "")).padEnd(28)} ${countOf(db, table, where)}`);
}
const fkErrors = db.prepare("PRAGMA foreign_key_check").all();
console.log(`\n  integrity_check:   ${db.prepare("PRAGMA integrity_check").get().integrity_check}`);
console.log(`  foreign_key_check: ${fkErrors.length} error(s)`);
console.log(`  marker rows written: ${soldPerItem.length}`);
db.close();
