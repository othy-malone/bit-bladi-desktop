#!/usr/bin/env node
// Bit Bladi — menu ↔ stock coverage audit.
//
// Answers the one question "how many dishes have a recipe?" can't: whether
// selling each dish on the menu actually moves stock. A recipe line on a
// deactivated stock item looks like a link on every screen and deducts
// nothing (applySaleDeduction skips inactive items so a stale link can
// never fail a sale), so it is counted separately here.
//
// Strictly read-only — it opens the database in readOnly mode and writes
// nothing, which is what makes it safe to point at the live install. It is
// also the only way to check the live data without putting a test order
// through the real POS, which would land in that day's real takings.
//
//   node scripts/inventory-audit.mjs                    # prisma/dev.db
//   node scripts/inventory-audit.mjs <path-to.db>       # e.g. the installed app's
//
// The installed standalone app keeps its database at
//   %APPDATA%\com.bitbladi.pos\bitbladi.db

import { DatabaseSync } from "node:sqlite";
import { argv, exit } from "node:process";

const dbPath = argv[2] ?? "prisma/dev.db";

let db;
try {
  db = new DatabaseSync(dbPath, { readOnly: true });
} catch (err) {
  console.error(`Couldn't open ${dbPath}: ${err.message}`);
  exit(1);
}

const all = (sql) => db.prepare(sql).all();

const dishes = all(`
  SELECT m.id, m.name, m.isAvailable, c.name AS category, c.isActive AS categoryActive
  FROM MenuItem m JOIN Category c ON c.id = m.categoryId
  ORDER BY c.sortOrder, c.name, m.name
`);

const lines = all(`
  SELECT mi.menuItemId, mi.quantityPerSale, ii.name AS stockName, ii.unit,
         ii.isActive AS stockActive, ii.quantityOnHand
  FROM MenuItemIngredient mi JOIN InventoryItem ii ON ii.id = mi.inventoryItemId
`);

const byDish = new Map();
for (const line of lines) {
  const list = byDish.get(line.menuItemId) ?? [];
  list.push(line);
  byDish.set(line.menuItemId, list);
}

/** Mirrors toManagedMenuItemDto's stockLinkStatus exactly — keep the two in step. */
function statusOf(dishId) {
  const recipe = byDish.get(dishId) ?? [];
  if (recipe.length === 0) return "NOT_LINKED";
  // Mirrors the server: ANY dead line makes it BROKEN, not only an
  // entirely dead recipe.
  return recipe.every((l) => l.stockActive) ? "TRACKED" : "BROKEN";
}

/**
 * Both kinds of BROKEN, which need different action from a manager:
 * a recipe where SOME lines still deduct is quietly under-deducting the
 * dead ones on every sale, while one where NONE do moves no stock at all.
 */
function partiallyTracked(dishId) {
  const recipe = byDish.get(dishId) ?? [];
  return recipe.some((l) => l.stockActive) && recipe.some((l) => !l.stockActive);
}

/** min over active lines of floor(on hand ÷ per sale) — computeMenuAvailability's rule. */
function sellableNow(dishId) {
  const recipe = (byDish.get(dishId) ?? []).filter((l) => l.stockActive && Number(l.quantityPerSale) > 0);
  if (recipe.length === 0) return null;
  return Math.min(
    ...recipe.map((l) => Math.max(0, Math.floor((Number(l.quantityOnHand) + 1e-6) / Number(l.quantityPerSale))))
  );
}

const describe = (dishId) =>
  (byDish.get(dishId) ?? [])
    .map((l) => `${l.quantityPerSale} ${l.unit} ${l.stockName}${l.stockActive ? "" : " [DEACTIVATED]"}`)
    .join(" + ") || "—";

const buckets = { TRACKED: [], BROKEN: [], NOT_LINKED: [] };
for (const dish of dishes) buckets[statusOf(dish.id)].push(dish);

console.log(`Bit Bladi — menu ↔ stock coverage\n${dbPath}\n${"=".repeat(72)}`);
console.log(
  `${dishes.length} menu items: ${buckets.TRACKED.length} tracked, ` +
    `${buckets.BROKEN.length} broken, ${buckets.NOT_LINKED.length} not linked\n`
);

console.log("TRACKED — a sale deducts, a cancellation puts it back");
for (const d of buckets.TRACKED) {
  const left = sellableNow(d.id);
  const flags = [d.isAvailable ? null : "dish disabled", left === 0 ? "OUT OF STOCK" : null]
    .filter(Boolean)
    .join(", ");
  console.log(`  ${d.category} / ${d.name}: ${describe(d.id)}  → ${left} sellable${flags ? ` (${flags})` : ""}`);
}

const underDeducting = buckets.BROKEN.filter((d) => partiallyTracked(d.id));
const deductingNothing = buckets.BROKEN.filter((d) => !partiallyTracked(d.id));

if (underDeducting.length > 0) {
  console.log("\nUNDER-DEDUCTING — part of the recipe points at a deactivated stock item");
  console.log("  (the rest still deducts, so this is invisible without looking)");
  for (const d of underDeducting) console.log(`  ${d.category} / ${d.name}: ${describe(d.id)}`);
}

if (deductingNothing.length > 0) {
  console.log("\nBROKEN — looks linked, deducts nothing (reactivate or merge the stock item)");
  for (const d of deductingNothing) console.log(`  ${d.category} / ${d.name}: ${describe(d.id)}`);
}

if (buckets.NOT_LINKED.length > 0) {
  console.log("\nNOT LINKED — sells freely, writes no inventory rows");
  for (const d of buckets.NOT_LINKED) console.log(`  ${d.category} / ${d.name}`);
}

// Only the pairs still worth acting on: two live items competing for the
// same name, or a retired one still holding a count someone has to decide
// about. A duplicate already merged away keeps its name — that is how old
// reports stay readable — so listing it forever would be permanent noise.
const dupes = all(`
  SELECT LOWER(TRIM(name)) AS k, COUNT(*) AS n,
         SUM(isActive) AS activeCount,
         SUM(CASE WHEN isActive = 0 AND quantityOnHand > 0 THEN 1 ELSE 0 END) AS retiredWithStock,
         GROUP_CONCAT(name || ' (' || quantityOnHand || ' ' || unit ||
                      CASE isActive WHEN 1 THEN '' ELSE ', deactivated' END || ')', '  |  ') AS names
  FROM InventoryItem GROUP BY k
  HAVING n > 1 AND (activeCount > 1 OR retiredWithStock > 0)
`);
if (dupes.length > 0) {
  console.log("\nDUPLICATE STOCK NAMES — same name, different case/spacing; merge them");
  for (const d of dupes) console.log(`  ${d.names}`);
}

const stranded = all(`
  SELECT name, quantityOnHand, unit FROM InventoryItem
  WHERE isActive = 0 AND quantityOnHand > 0 ORDER BY name
`);
if (stranded.length > 0) {
  console.log("\nSTOCK STRANDED ON DEACTIVATED ITEMS — merge it into the item you kept, or write it off");
  for (const s of stranded) console.log(`  ${s.name}: ${s.quantityOnHand} ${s.unit}`);
}

// The deduct/restore ledger has to balance for every cancelled order: what
// a cancellation puts back must equal exactly what its submission took.
const cancelled = all(`
  SELECT o.orderNumber, o.status,
    (SELECT IFNULL(SUM(quantity),0) FROM InventoryTransaction t WHERE t.orderId=o.id AND t.type='SALE') AS sold,
    (SELECT IFNULL(SUM(quantity),0) FROM InventoryTransaction t WHERE t.orderId=o.id AND t.type='SALE_REVERSED') AS returned
  FROM "Order" o WHERE o.status IN ('CANCELLED','VOIDED')
`);
const unbalanced = cancelled.filter((o) => Number(o.sold) !== Number(o.returned));
console.log(
  `\nLEDGER: ${cancelled.length} cancelled/voided order(s), ` +
    (unbalanced.length === 0
      ? "every one returned exactly what it took."
      : `${unbalanced.length} did NOT balance:`)
);
for (const o of unbalanced) console.log(`  #${o.orderNumber} (${o.status}): took ${o.sold}, returned ${o.returned}`);

const orphanSales = all(
  `SELECT COUNT(*) AS c FROM InventoryTransaction WHERE type IN ('SALE','SALE_REVERSED') AND orderId IS NULL`
)[0].c;
if (orphanSales > 0) console.log(`  ${orphanSales} SALE/SALE_REVERSED row(s) carry no order number.`);

db.close();
