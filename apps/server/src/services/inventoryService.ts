import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { AppError } from "../lib/AppError.js";
import { recordAuditLog } from "./auditService.js";
import { emitBroadcast, emitToRoles } from "../websocket/realtime.js";
import { toInventoryCategoryDto, toInventoryItemDto, toInventoryTransactionDto } from "./mappers.js";
import type { RequestContext } from "./authService.js";
import type {
  CreateInventoryItemInput,
  RecordInventoryTransactionInput,
  UpdateInventoryItemInput,
} from "@bit-bladi/validation";
import type { InventoryCategoryDto, InventoryItemDto, InventoryTransactionDto } from "@bit-bladi/types";

const txInclude = { inventoryItem: true, user: true, order: { select: { orderNumber: true } } } as const;
// recipeLines is counted on every read and write of an item so the Stock
// page can show "used by N dishes" and warn before a deactivation that
// would silently stop tracking them.
const itemInclude = { category: true, _count: { select: { recipeLines: true } } } as const;

/**
 * Stock item names are compared case- and space-insensitively everywhere
 * this service looks one up. The database's own @unique on name is exact
 * (SQLite has no case-insensitive unique index without a COLLATE clause
 * Prisma can't express), which is how "Rice" and "rice" — and "Eggplant
 * Salat" and "Eggplant salat" — both came to exist on the live install,
 * each with its own stock count and its own half of the history. New
 * duplicates are refused here; the pair already in the database is folded
 * together with mergeItems().
 */
const nameKey = (name: string) => name.trim().toLowerCase();

/**
 * The dishes a stock item feeds that could still be SOLD — i.e. recipe
 * lines on an available dish.
 *
 * A disabled dish's recipe is dormant: it cannot be ordered, so nothing can
 * silently under-deduct while it stays that way, and re-enabling it already
 * shows up on the menu screen as "Not tracking"/"Under-deducting" (§ menu ↔
 * stock linking). Counting dormant recipes as blockers is what trapped a
 * manager who had already taken a prepared dish off the menu and then could
 * neither deactivate nor remove its stock item, with no duplicate to merge
 * it into (reported 2026-09-19, "Kuku Soup").
 */
async function findSellableDishesUsing(inventoryItemId: string): Promise<string[]> {
  const lines = await prisma.menuItemIngredient.findMany({
    where: { inventoryItemId, menuItem: { isAvailable: true } },
    select: { menuItem: { select: { name: true } } },
  });
  return lines.map((l) => l.menuItem.name);
}

/** One wording for both the deactivate and the delete guard, so they can't drift. */
function recipeStillInUseMessage(itemName: string, dishes: string[]): string {
  return (
    `${itemName} still feeds ${dishes.length} dish${dishes.length === 1 ? "" : "es"} still on the menu ` +
    `(${dishes.join(", ")}). Change ${dishes.length === 1 ? "that recipe" : "those recipes"} first, ` +
    `or take ${dishes.length === 1 ? "that dish" : "those dishes"} off the menu.`
  );
}

/** Case-insensitive name lookup — see nameKey. `exceptId` skips the row being renamed. */
async function findItemByName(name: string, exceptId?: string) {
  const key = nameKey(name);
  // The stock list is a restaurant's cupboard, not a warehouse — scanning
  // it in memory is cheaper than the raw-SQL COLLATE query this would
  // otherwise need, and it behaves identically on SQLite and Postgres.
  const candidates = await prisma.inventoryItem.findMany({ include: itemInclude });
  const matches = candidates.filter((i) => nameKey(i.name) === key && i.id !== exceptId);
  // An ACTIVE match always wins. A merged-away duplicate keeps its name on
  // purpose, so old reports still read correctly — which means after
  // folding "rice" into "Rice" the database holds both, one deactivated.
  // Returning whichever happened to come back first let a manager typing
  // "rice" into Add item hit the deactivated row, take the reactivate
  // branch, and end up with two active items sharing one name again —
  // precisely the state this release exists to prevent.
  return matches.find((i) => i.isActive) ?? matches[0] ?? null;
}

// The stock categories called out for this restaurant's inventory —
// deliberately separate from menu categories (see schema.prisma comment on
// InventoryCategory). sortOrder keeps them in this same order on the Stock
// page instead of alphabetical, so "Meat & Poultry" always leads.
//
// "Prepared Dishes" is last but is the busiest one here: this kitchen
// tracks ready-to-sell plates rather than the raw ingredients that went
// into them, so most stock items land in it, and it is the category the
// "Add item" form on Menu Management files a new dish's stock item under.
// It was created by hand on the existing install before being listed here;
// ensureDefaultCategories upserts, so that row keeps the sortOrder it has.
const DEFAULT_CATEGORIES = [
  "Meat & Poultry",
  "Fish & Seafood",
  "Grains & Dry Foods",
  "Vegetables",
  "Dairy & Eggs",
  "Spices, Sauces & Cooking Ingredients",
  "Drinks",
  "Packaging & Consumables",
  "Prepared Dishes",
];

/** Idempotent — safe to call on every server start (mirrors expenseService's ensureDefaultCategories). */
export async function ensureDefaultCategories(): Promise<void> {
  for (const [index, name] of DEFAULT_CATEGORIES.entries()) {
    await prisma.inventoryCategory.upsert({
      where: { name },
      update: {},
      create: { name, sortOrder: index, isDefault: true },
    });
  }
}

export async function listCategories(): Promise<InventoryCategoryDto[]> {
  const categories = await prisma.inventoryCategory.findMany({
    where: { isActive: true },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
  });
  return categories.map(toInventoryCategoryDto);
}

export async function createCategory(
  name: string,
  actor: { id: string },
  ctx: RequestContext
): Promise<InventoryCategoryDto> {
  const existing = await prisma.inventoryCategory.findUnique({ where: { name } });
  if (existing) {
    if (existing.isActive) return toInventoryCategoryDto(existing);
    const reactivated = await prisma.inventoryCategory.update({ where: { id: existing.id }, data: { isActive: true } });
    return toInventoryCategoryDto(reactivated);
  }

  const count = await prisma.inventoryCategory.count();
  const category = await prisma.inventoryCategory.create({ data: { name, sortOrder: count } });
  await recordAuditLog({
    userId: actor.id,
    action: "INVENTORY_CATEGORY_CREATED",
    entityType: "InventoryCategory",
    entityId: category.id,
    newValue: { name },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });
  return toInventoryCategoryDto(category);
}

async function findCategoryOrThrow(id: string) {
  const category = await prisma.inventoryCategory.findUnique({ where: { id } });
  if (!category || !category.isActive) {
    throw AppError.badRequest("Unknown stock category");
  }
  return category;
}

export async function listItems(includeInactive: boolean): Promise<InventoryItemDto[]> {
  const items = await prisma.inventoryItem.findMany({
    where: includeInactive ? undefined : { isActive: true },
    include: itemInclude,
    orderBy: { name: "asc" },
  });
  return items.map(toInventoryItemDto);
}

export async function createItem(
  input: CreateInventoryItemInput,
  actor: { id: string },
  ctx: RequestContext
): Promise<InventoryItemDto> {
  await findCategoryOrThrow(input.categoryId);

  const existing = await findItemByName(input.name);
  if (existing) {
    if (existing.isActive) {
      // Names the existing spelling: the whole point of the case-insensitive
      // match is that "rice" and "Rice" look like different items to whoever
      // is typing, so the message has to show which one is already there.
      throw AppError.conflict(`"${existing.name}" is already a stock item — record stock against that one instead`);
    }
    // Reactivating a previously-deactivated item preserves its transaction
    // history — matches ExpenseCategory's reactivate-on-recreate pattern.
    const reactivated = await prisma.inventoryItem.update({
      where: { id: existing.id },
      data: { isActive: true, unit: input.unit, categoryId: input.categoryId, lowStockThreshold: input.lowStockThreshold },
      include: itemInclude,
    });
    await recordAuditLog({
      userId: actor.id,
      action: "INVENTORY_ITEM_REACTIVATED",
      entityType: "InventoryItem",
      entityId: reactivated.id,
      newValue: { name: input.name },
      ip: ctx.ip,
      userAgent: ctx.userAgent,
    });
    return toInventoryItemDto(reactivated);
  }

  const item = await prisma.inventoryItem.create({
    data: { name: input.name, unit: input.unit, categoryId: input.categoryId, lowStockThreshold: input.lowStockThreshold },
    include: itemInclude,
  });

  await recordAuditLog({
    userId: actor.id,
    action: "INVENTORY_ITEM_CREATED",
    entityType: "InventoryItem",
    entityId: item.id,
    newValue: { name: input.name, unit: input.unit, category: item.category?.name ?? null },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  return toInventoryItemDto(item);
}

async function findItemOrThrow(id: string) {
  const item = await prisma.inventoryItem.findUnique({ where: { id }, include: itemInclude });
  if (!item) {
    throw AppError.notFound("Inventory item not found");
  }
  return item;
}

export async function updateItem(
  id: string,
  input: UpdateInventoryItemInput,
  actor: { id: string },
  ctx: RequestContext
): Promise<InventoryItemDto> {
  const existing = await findItemOrThrow(id);

  if (input.name && nameKey(input.name) !== nameKey(existing.name)) {
    const nameTaken = await findItemByName(input.name, id);
    if (nameTaken) {
      throw AppError.conflict(`"${nameTaken.name}" is already a stock item — merge the two instead of renaming`);
    }
  }

  // Deactivating an item a recipe still points at is the one change that
  // breaks tracking without any visible sign: applySaleDeduction skips
  // inactive items (so a stale link can never fail a sale), which means the
  // dish keeps selling and silently stops moving stock. That is how "Kisra
  // Flour" ended up looking linked while tracking nothing. Refused here,
  // with the dishes named so the manager knows what to re-point first —
  // merging a duplicate away still works, because mergeItems moves the
  // recipe lines off the duplicate before it deactivates it.
  if (input.isActive === false && existing.isActive) {
    const dishes = await findSellableDishesUsing(id);
    if (dishes.length > 0) {
      throw AppError.conflict(recipeStillInUseMessage(existing.name, dishes));
    }
  }

  if (input.categoryId) {
    await findCategoryOrThrow(input.categoryId);
  }

  const updated = await prisma.inventoryItem.update({
    where: { id },
    data: {
      name: input.name,
      unit: input.unit,
      categoryId: input.categoryId,
      lowStockThreshold: input.lowStockThreshold,
      isActive: input.isActive,
    },
    include: itemInclude,
  });

  await recordAuditLog({
    userId: actor.id,
    action: "INVENTORY_ITEM_UPDATED",
    entityType: "InventoryItem",
    entityId: id,
    oldValue: toInventoryItemDto(existing),
    newValue: toInventoryItemDto(updated),
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  // (De)activating a stock item turns tracking off/on for every dish using it.
  notifyStockChanged([id]);

  return toInventoryItemDto(updated);
}

export interface MergeResult {
  kept: InventoryItemDto;
  merged: InventoryItemDto;
  movedRecipeLines: number;
  droppedRecipeLines: number;
  movedTransactions: number;
  quantityMoved: string;
}

/**
 * Permanently removes a stock item — the owner-only, irreversible option
 * beside deactivating it (§ Delete stock item, 2026-09-19).
 *
 * What it destroys: the item row, its whole InventoryTransaction ledger
 * (every receipt, adjustment, wastage and sale deduction it ever recorded)
 * and any dormant recipe lines still pointing at it.
 *
 * What it CANNOT touch, by the shape of the schema rather than by care
 * taken here: orders, receipts, bills, payments and every sales report.
 * None of them reference InventoryItem — an OrderItem carries its own
 * nameSnapshot/priceSnapshot and points at a MenuItem, never at stock. So a
 * past order that included this item stays complete, its receipt still
 * reprints, and revenue is unaffected. Cancelling such an order later is a
 * clean no-op: reverseSaleDeduction finds no SALE rows for it and returns
 * early.
 *
 * Refused while a dish that is still ON THE MENU uses it, because deleting
 * the recipe line underneath a sellable dish would silently stop it
 * tracking stock — the same rule, and the same wording, as deactivating.
 *
 * Nothing about this is recoverable, so the audit entry records what was
 * destroyed (name, unit, quantity on hand, how many ledger rows and which
 * dormant dishes lost a recipe line). That trail is the only thing left
 * afterwards, which is exactly why it is written in full.
 */
export async function deleteItem(id: string, actorId: string, ctx: RequestContext): Promise<void> {
  const existing = await prisma.inventoryItem.findUnique({ where: { id } });
  if (!existing) {
    throw AppError.notFound("Stock item not found");
  }

  const sellable = await findSellableDishesUsing(id);
  if (sellable.length > 0) {
    throw AppError.conflict(recipeStillInUseMessage(existing.name, sellable));
  }

  // Counted before the delete — afterwards there is nothing left to count.
  const dormantLines = await prisma.menuItemIngredient.findMany({
    where: { inventoryItemId: id },
    select: { menuItem: { select: { name: true } } },
  });
  const ledgerRows = await prisma.inventoryTransaction.count({ where: { inventoryItemId: id } });

  // One transaction: the children first (neither relation cascades), then
  // the item. Either all of it goes or none of it does — a half-deleted
  // item with orphaned ledger rows would be worse than not deleting at all.
  await prisma.$transaction([
    prisma.menuItemIngredient.deleteMany({ where: { inventoryItemId: id } }),
    prisma.inventoryTransaction.deleteMany({ where: { inventoryItemId: id } }),
    prisma.inventoryItem.delete({ where: { id } }),
  ]);

  await recordAuditLog({
    userId: actorId,
    action: "INVENTORY_ITEM_DELETED",
    entityType: "InventoryItem",
    entityId: id,
    oldValue: {
      name: existing.name,
      unit: existing.unit,
      quantityOnHand: existing.quantityOnHand.toString(),
      ledgerRowsDestroyed: ledgerRows,
      recipeLinesRemoved: dormantLines.map((l) => l.menuItem.name),
    },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });
}

/**
 * Folds a duplicate stock item into the one being kept, so a restaurant
 * that ended up with both "Rice" and "rice" has one count and one history
 * again instead of two halves of each.
 *
 * Nothing is deleted. The duplicate's transactions are re-pointed at the
 * survivor and its quantity is added to the survivor's, which keeps the
 * invariant this service is built on — quantityOnHand is the running total
 * of that item's transactions — true for the survivor afterwards without
 * inventing a correcting ADJUSTMENT row that would double-count the move
 * in the ledger. The duplicate is left at zero and deactivated, with its
 * name intact, so old reports still read correctly.
 *
 * Units must match. Adding 20 kg to 100 bottles produces a number that
 * means nothing, and there is no safe way to guess a conversion, so that
 * is refused rather than resolved.
 */
export async function mergeItems(
  duplicateId: string,
  intoId: string,
  actor: { id: string },
  ctx: RequestContext
): Promise<MergeResult> {
  if (duplicateId === intoId) {
    throw AppError.badRequest("Pick a different stock item to merge into");
  }

  const duplicate = await findItemOrThrow(duplicateId);
  const target = await findItemOrThrow(intoId);

  if (!target.isActive) {
    throw AppError.badRequest(`${target.name} is deactivated — reactivate it first, or merge the other way round`);
  }
  if (nameKey(duplicate.unit) !== nameKey(target.unit)) {
    throw AppError.badRequest(
      `${duplicate.name} is counted in ${duplicate.unit} and ${target.name} in ${target.unit}. ` +
        `Give them the same unit before merging — there is no safe way to convert one into the other automatically.`
    );
  }

  const result = await prisma.$transaction(async (tx) => {
    // Re-read inside the transaction. Read outside it, a sale or a manual
    // movement on the duplicate committing in between would have its
    // InventoryTransaction row moved to the survivor while the survivor
    // was incremented by the stale pre-movement figure — leaving its
    // running total no longer equal to the sum of its own rows, the exact
    // invariant this merge relies on to skip a correcting adjustment.
    const duplicateNow = await tx.inventoryItem.findUniqueOrThrow({ where: { id: duplicateId } });
    const quantityMoved = Number(duplicateNow.quantityOnHand);
    // A dish can't hold two recipe lines for one stock item (the schema's
    // @@unique([menuItemId, inventoryItemId])), and it shouldn't: if a dish
    // already draws on the survivor, re-pointing its duplicate line would
    // make the same sale deduct twice. Those lines are dropped instead.
    const duplicateLines = await tx.menuItemIngredient.findMany({ where: { inventoryItemId: duplicateId } });
    const targetLines = await tx.menuItemIngredient.findMany({
      where: { inventoryItemId: intoId },
      select: { id: true, menuItemId: true, quantityPerSale: true },
    });
    const alreadyOnTarget = new Set(targetLines.map((l) => l.menuItemId));

    const toDrop = duplicateLines.filter((l) => alreadyOnTarget.has(l.menuItemId));
    const toMove = duplicateLines.filter((l) => !alreadyOnTarget.has(l.menuItemId));

    // A dish that drew on BOTH items was drawing on the same physical
    // thing twice, so its real consumption is the two amounts added
    // together: Rice 1 kg + rice 0.5 kg becomes Rice 1.5 kg. Dropping the
    // duplicate line outright — as this first did, to avoid deducting
    // twice — quietly reduced what the dish consumed from then on, a
    // recipe change nobody approved.
    for (const line of toDrop) {
      const survivor = targetLines.find((l) => l.menuItemId === line.menuItemId);
      if (survivor) {
        await tx.menuItemIngredient.update({
          where: { id: survivor.id },
          data: { quantityPerSale: { increment: line.quantityPerSale } },
        });
      }
    }
    if (toDrop.length > 0) {
      await tx.menuItemIngredient.deleteMany({ where: { id: { in: toDrop.map((l) => l.id) } } });
    }
    for (const line of toMove) {
      await tx.menuItemIngredient.update({ where: { id: line.id }, data: { inventoryItemId: intoId } });
    }

    const { count: movedTransactions } = await tx.inventoryTransaction.updateMany({
      where: { inventoryItemId: duplicateId },
      data: { inventoryItemId: intoId },
    });

    const kept = await tx.inventoryItem.update({
      where: { id: intoId },
      data: { quantityOnHand: { increment: quantityMoved } },
      include: itemInclude,
    });
    const merged = await tx.inventoryItem.update({
      where: { id: duplicateId },
      data: { quantityOnHand: 0, isActive: false },
      include: itemInclude,
    });

    return {
      kept,
      merged,
      movedRecipeLines: toMove.length,
      droppedRecipeLines: toDrop.length,
      movedTransactions,
      quantityMoved,
    };
  });

  await recordAuditLog({
    userId: actor.id,
    action: "INVENTORY_ITEMS_MERGED",
    entityType: "InventoryItem",
    entityId: intoId,
    oldValue: {
      mergedItemId: duplicateId,
      mergedItemName: duplicate.name,
      mergedQuantity: result.quantityMoved.toString(),
      keptQuantityBefore: target.quantityOnHand.toString(),
    },
    newValue: {
      keptItemName: target.name,
      keptQuantityAfter: result.kept.quantityOnHand.toString(),
      recipeLinesMoved: result.movedRecipeLines,
      recipeLinesDropped: result.droppedRecipeLines,
      transactionsMoved: result.movedTransactions,
    },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  // Both sides moved: the survivor gained stock (dishes may be sellable
  // again) and the duplicate is gone from the pickers.
  notifyStockChanged([duplicateId, intoId]);

  return {
    kept: toInventoryItemDto(result.kept),
    merged: toInventoryItemDto(result.merged),
    movedRecipeLines: result.movedRecipeLines,
    droppedRecipeLines: result.droppedRecipeLines,
    movedTransactions: result.movedTransactions,
    quantityMoved: result.quantityMoved.toString(),
  };
}

export interface TransactionFilters {
  inventoryItemId?: string;
  from?: Date;
  to?: Date;
}

export async function listTransactions(filters: TransactionFilters): Promise<InventoryTransactionDto[]> {
  const transactions = await prisma.inventoryTransaction.findMany({
    where: {
      inventoryItemId: filters.inventoryItemId,
      createdAt: { gte: filters.from, lt: filters.to },
    },
    include: txInclude,
    orderBy: { createdAt: "desc" },
  });
  return transactions.map(toInventoryTransactionDto);
}

/**
 * Every stock change is a recorded transaction, never a direct edit to
 * quantityOnHand — the transaction log is the source of truth, the running
 * total on InventoryItem is a cache kept in sync in the same DB
 * transaction (§ same pattern as Payment/Bill: a derived total updated
 * atomically alongside the record that changed it).
 *
 * STOCK_IN and ADJUSTMENT/INCREASE add; STOCK_OUT, WASTAGE, and
 * ADJUSTMENT/DECREASE subtract. quantity is always the positive magnitude
 * the caller entered — the sign is derived here, never trusted from the
 * client directly, so "type" and "quantity" can't disagree about direction.
 */
export async function recordTransaction(
  itemId: string,
  input: RecordInventoryTransactionInput,
  actor: { id: string },
  ctx: RequestContext
): Promise<{ item: InventoryItemDto; transaction: InventoryTransactionDto }> {
  const item = await findItemOrThrow(itemId);
  if (!item.isActive) {
    throw AppError.conflict("This inventory item is deactivated");
  }

  const subtracts =
    input.type === "STOCK_OUT" || input.type === "WASTAGE" || (input.type === "ADJUSTMENT" && input.direction === "DECREASE");

  // Relative, never absolute.
  //
  // This used to read quantityOnHand, add the delta in JavaScript, and
  // write the resulting figure back. Two movements recorded in the same
  // moment — a delivery at the office screen while someone records
  // wastage at another — would both read the same starting number and the
  // second write would silently discard the first. Recording 10, 20, 30
  // and 40 together left 30 on the shelf instead of 100.
  //
  // increment/decrement let the database compose the movements instead,
  // and the conditional `gte` makes the never-below-zero rule atomic with
  // the write rather than a check that can go stale between reading and
  // writing. Same shape as applySaleDeduction, which was already doing
  // this correctly — manual movements were the odd one out.
  const { updatedItem, transaction } = await prisma.$transaction(async (tx) => {
    if (subtracts) {
      const { count } = await tx.inventoryItem.updateMany({
        where: { id: itemId, quantityOnHand: { gte: input.quantity } },
        data: { quantityOnHand: { decrement: input.quantity } },
      });
      if (count === 0) {
        const current = await tx.inventoryItem.findUniqueOrThrow({ where: { id: itemId } });
        throw AppError.badRequest(
          `That would take ${item.name} below zero (currently ${current.quantityOnHand}, on hand)`
        );
      }
    } else {
      await tx.inventoryItem.update({
        where: { id: itemId },
        data: { quantityOnHand: { increment: input.quantity } },
      });
    }

    return {
      updatedItem: await tx.inventoryItem.findUniqueOrThrow({ where: { id: itemId }, include: itemInclude }),
      transaction: await tx.inventoryTransaction.create({
        data: {
          inventoryItemId: itemId,
          type: input.type,
          quantity: input.quantity,
          note: input.note,
          userId: actor.id,
        },
        include: txInclude,
      }),
    };
  });

  await recordAuditLog({
    userId: actor.id,
    action: "INVENTORY_TRANSACTION_RECORDED",
    entityType: "InventoryTransaction",
    entityId: transaction.id,
    newValue: { itemName: item.name, type: input.type, quantity: input.quantity, note: input.note ?? null },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  // Restocking a sold-out item makes its dishes sellable again at once.
  notifyStockChanged([itemId]);

  return { item: toInventoryItemDto(updatedItem), transaction: toInventoryTransactionDto(transaction) };
}

// ── Sale-driven stock movement ───────────────────────────────────────
//
// Everything below is written by the system, never by a person, and is
// always called with the caller's own transaction client so the stock
// movement commits or rolls back together with the order that caused it.
// It deliberately does NOT reuse recordTransaction() above: that function
// opens its own transaction. Sales follow the same never-below-zero rule as
// manual movements (product decision 2026-09-11, replacing the earlier
// "a sale may go negative"): an order that needs more than is on hand is
// refused before anything is written — see assertStockForOrder.

/** Tolerance for fractional recipes (½ chicken, 0.05 kg) so float noise never flips availability. */
const STOCK_EPSILON = 1e-6;

type StockDb = Prisma.TransactionClient | typeof prisma;

/**
 * How many of each stock-tracked dish can be sold right now, from the stock
 * quantities the inventory system already holds — nothing is stored
 * separately. For a multi-ingredient recipe it's the scarcest ingredient
 * that decides: floor(on hand ÷ per-sale) for each, the lowest wins.
 *
 * A dish is "tracked" only through recipe lines on ACTIVE stock items;
 * dishes with no such line are absent from the map and are never out of
 * stock (the existing opt-in-per-dish rule — a deactivated stock item
 * stops tracking, exactly as applySaleDeduction already treats it).
 */
export async function computeMenuAvailability(db: StockDb, menuItemIds?: string[]): Promise<Map<string, number>> {
  const lines = await db.menuItemIngredient.findMany({
    where: {
      ...(menuItemIds ? { menuItemId: { in: menuItemIds } } : {}),
      inventoryItem: { isActive: true },
    },
    select: { menuItemId: true, quantityPerSale: true, inventoryItem: { select: { quantityOnHand: true } } },
  });

  const available = new Map<string, number>();
  for (const line of lines) {
    const perSale = Number(line.quantityPerSale);
    if (!(perSale > 0)) continue;
    const onHand = Number(line.inventoryItem.quantityOnHand);
    const sellable = Math.max(0, Math.floor((onHand + STOCK_EPSILON) / perSale));
    const current = available.get(line.menuItemId);
    available.set(line.menuItemId, current === undefined ? sellable : Math.min(current, sellable));
  }
  return available;
}

/**
 * The authoritative stock check for an order, run inside the order's own
 * transaction BEFORE the Order, its KOT, or any stock movement is written —
 * so a refused order leaves nothing behind: no partial sale, no KOT, no
 * deduction. The whole order is refused if any stock item it needs doesn't
 * have enough on hand, and the message names every dish that can't be sent.
 */
export async function assertStockForOrder(
  tx: Prisma.TransactionClient,
  items: { menuItemId: string; quantity: number }[],
  menuItemNames: Map<string, string>
): Promise<void> {
  const recipeLines = await tx.menuItemIngredient.findMany({
    where: { menuItemId: { in: items.map((i) => i.menuItemId) }, inventoryItem: { isActive: true } },
    select: { menuItemId: true, inventoryItemId: true, quantityPerSale: true },
  });
  const needed = collapseToSaleLines(items, recipeLines);
  if (needed.length === 0) return;

  const stock = await tx.inventoryItem.findMany({
    where: { id: { in: needed.map((n) => n.inventoryItemId) } },
    select: { id: true, quantityOnHand: true },
  });
  const onHand = new Map(stock.map((s) => [s.id, Number(s.quantityOnHand)]));
  const shortItems = new Set(
    needed.filter((n) => n.quantity > (onHand.get(n.inventoryItemId) ?? 0) + STOCK_EPSILON).map((n) => n.inventoryItemId)
  );
  if (shortItems.size === 0) return;

  const ordered = new Map<string, number>();
  for (const item of items) ordered.set(item.menuItemId, (ordered.get(item.menuItemId) ?? 0) + item.quantity);
  const affected = [...new Set(recipeLines.filter((l) => shortItems.has(l.inventoryItemId)).map((l) => l.menuItemId))];
  const available = await computeMenuAvailability(tx, affected);

  const problems = affected.map((menuItemId) => {
    const name = menuItemNames.get(menuItemId) ?? "An item";
    const left = available.get(menuItemId) ?? 0;
    const wanted = ordered.get(menuItemId) ?? 0;
    if (left < 1) return `${name} is out of stock.`;
    if (left < wanted) return `Only ${left} ${name} left — the order has ${wanted}.`;
    return `There isn't enough stock for ${name} together with the rest of this order.`;
  });
  const allOut = affected.every((id) => (available.get(id) ?? 0) < 1);
  throw new AppError(
    409,
    "OUT_OF_STOCK",
    `Cannot send order. ${problems.join(" ")} ${allOut ? "Please remove it from the order." : "Please remove it or reduce the quantity."}`
  );
}

/**
 * Tells every screen that stock moved: managers' Stock page (as before),
 * and — new — every signed-in screen, so a waiter's menu flips to OUT OF
 * STOCK (or back to available) without waiting for its polling fallback.
 */
export function notifyStockChanged(itemIds: string[]) {
  if (itemIds.length > 0) {
    emitToRoles(["MANAGER", "OWNER"], "inventory.updated", { itemIds });
  }
  emitBroadcast("stock.changed", { itemIds });
}

/** One stock item's worth of movement for a single order. */
interface SaleLine {
  inventoryItemId: string;
  quantity: number;
}

/**
 * Expands each ordered dish through its recipe, then collapses the result
 * into one deduction per stock item. Two separate "2 × Water" lines on the
 * same ticket become a single 4-bottle movement, and two different dishes
 * that both use rice become one combined rice movement — so the ledger
 * reads one row per stock item per order rather than a scatter that's hard
 * to reconcile against a physical count.
 *
 * A dish with no recipe rows contributes nothing at all — that
 * opt-in-per-dish behaviour is what makes this safe to roll out gradually.
 */
function collapseToSaleLines(
  orderItems: { menuItemId: string; quantity: number }[],
  recipeLines: { menuItemId: string; inventoryItemId: string; quantityPerSale: Prisma.Decimal }[]
): SaleLine[] {
  const recipeByMenuItem = new Map<string, typeof recipeLines>();
  for (const line of recipeLines) {
    const existing = recipeByMenuItem.get(line.menuItemId);
    if (existing) existing.push(line);
    else recipeByMenuItem.set(line.menuItemId, [line]);
  }

  const totals = new Map<string, number>();
  for (const ordered of orderItems) {
    for (const ingredient of recipeByMenuItem.get(ordered.menuItemId) ?? []) {
      const amount = ordered.quantity * Number(ingredient.quantityPerSale);
      totals.set(ingredient.inventoryItemId, (totals.get(ingredient.inventoryItemId) ?? 0) + amount);
    }
  }

  // Rounded to 6 places so fractional recipes (0.05 kg × 4) compare and
  // store exactly, never as 0.20000000000000001.
  return [...totals].map(([inventoryItemId, quantity]) => ({
    inventoryItemId,
    quantity: Math.round(quantity * 1e6) / 1e6,
  }));
}

/**
 * Deducts stock for a submitted order. Called from inside
 * orderService.createAndSendOrder's transaction, after its idempotency
 * replay check — a replayed "Send Order" returns before reaching this, so
 * a double-click can never deduct twice.
 *
 * Stock can never go below zero. orderService runs assertStockForOrder()
 * first and refuses the whole order with a clear message; the decrement
 * below is additionally conditional ("only while at least this much is on
 * hand"), so even two waiters sending the last unit at the same instant
 * can't both succeed — the loser's transaction throws and rolls back its
 * order and KOT with it.
 *
 * Returns the ids of stock items it moved, so the caller can decide
 * whether to emit a realtime refresh (nothing moved → nothing to tell).
 */
export async function applySaleDeduction(
  tx: Prisma.TransactionClient,
  order: { id: string; orderNumber: number; items: { menuItemId: string | null; quantity: number }[] },
  actorId: string
): Promise<string[]> {
  // A line whose dish has since been deleted has no menuItemId and no recipe
  // to look up. It can't occur on an order being created right now — the
  // dish was just read to price it — but the column is nullable, so the
  // impossible case is narrowed here rather than asserted away.
  const linkedItems = order.items.filter(
    (i): i is { menuItemId: string; quantity: number } => i.menuItemId !== null
  );
  const recipeLines = await tx.menuItemIngredient.findMany({
    where: { menuItemId: { in: linkedItems.map((i) => i.menuItemId) } },
    select: { menuItemId: true, inventoryItemId: true, quantityPerSale: true },
  });

  const saleLines = collapseToSaleLines(linkedItems, recipeLines);
  if (saleLines.length === 0) return [];

  for (const line of saleLines) {
    const item = await tx.inventoryItem.findUnique({ where: { id: line.inventoryItemId } });
    // A stock item deleted or deactivated after the link was made no longer
    // tracks stock at all — it neither blocks nor deducts (same rule
    // computeMenuAvailability uses).
    if (!item || !item.isActive) continue;

    // Atomic and conditional: decrements only while enough is on hand, so
    // stock can't cross zero even under a race that slipped past the check.
    const { count } = await tx.inventoryItem.updateMany({
      where: { id: line.inventoryItemId, quantityOnHand: { gte: line.quantity } },
      data: { quantityOnHand: { decrement: line.quantity } },
    });
    if (count === 0) {
      throw new AppError(
        409,
        "OUT_OF_STOCK",
        `Cannot send order. ${item.name} is out of stock. Please remove it from the order.`
      );
    }
    await tx.inventoryTransaction.create({
      data: {
        inventoryItemId: line.inventoryItemId,
        type: "SALE",
        quantity: line.quantity,
        note: `Order #${order.orderNumber}`,
        userId: actorId,
        orderId: order.id,
      },
    });
  }

  return saleLines.map((l) => l.inventoryItemId);
}

/**
 * Puts back what a cancelled order took. Mirrors applySaleDeduction, with
 * one extra rule: it refuses to run twice for the same order. The caller's
 * "order is already cancelled → 409" check already makes a second
 * cancellation impossible in practice; this is the belt-and-braces version
 * that also holds if a reversal is ever triggered from somewhere new.
 *
 * Deliberately NOT called when a payment is voided: that reverses money,
 * not food — the dish was still cooked and eaten (§ stock deduction plan).
 */
export async function reverseSaleDeduction(
  tx: Prisma.TransactionClient,
  orderId: string,
  actorId: string
): Promise<string[]> {
  const alreadyReversed = await tx.inventoryTransaction.findFirst({
    where: { orderId, type: "SALE_REVERSED" },
    select: { id: true },
  });
  if (alreadyReversed) return [];

  const saleRows = await tx.inventoryTransaction.findMany({
    where: { orderId, type: "SALE" },
  });
  if (saleRows.length === 0) return [];

  const order = await tx.order.findUnique({ where: { id: orderId }, select: { orderNumber: true } });

  for (const row of saleRows) {
    const item = await tx.inventoryItem.findUnique({ where: { id: row.inventoryItemId } });
    if (!item) continue;

    // Atomic increment — no read-then-write window for a concurrent sale to be lost in.
    await tx.inventoryItem.update({
      where: { id: row.inventoryItemId },
      data: { quantityOnHand: { increment: row.quantity } },
    });
    await tx.inventoryTransaction.create({
      data: {
        inventoryItemId: row.inventoryItemId,
        type: "SALE_REVERSED",
        quantity: row.quantity,
        note: `Order #${order?.orderNumber ?? "?"} cancelled`,
        userId: actorId,
        orderId,
      },
    });
  }

  return saleRows.map((r) => r.inventoryItemId);
}
