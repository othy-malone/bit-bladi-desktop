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
const itemInclude = { category: true } as const;

// The eight stock categories called out for this restaurant's inventory —
// deliberately separate from menu categories (see schema.prisma comment on
// InventoryCategory). sortOrder keeps them in this same order on the Stock
// page instead of alphabetical, so "Meat & Poultry" always leads.
const DEFAULT_CATEGORIES = [
  "Meat & Poultry",
  "Fish & Seafood",
  "Grains & Dry Foods",
  "Vegetables",
  "Dairy & Eggs",
  "Spices, Sauces & Cooking Ingredients",
  "Drinks",
  "Packaging & Consumables",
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

  const existing = await prisma.inventoryItem.findUnique({ where: { name: input.name } });
  if (existing) {
    if (existing.isActive) {
      throw AppError.conflict("An inventory item with this name already exists");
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

  if (input.name && input.name !== existing.name) {
    const nameTaken = await prisma.inventoryItem.findUnique({ where: { name: input.name } });
    if (nameTaken) {
      throw AppError.conflict("An inventory item with this name already exists");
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
  const delta = subtracts ? -input.quantity : input.quantity;
  const newQuantity = Number(item.quantityOnHand) + delta;
  if (newQuantity < 0) {
    throw AppError.badRequest(
      `That would take ${item.name} below zero (currently ${item.quantityOnHand}, on hand)`
    );
  }

  const [updatedItem, transaction] = await prisma.$transaction([
    prisma.inventoryItem.update({ where: { id: itemId }, data: { quantityOnHand: newQuantity }, include: itemInclude }),
    prisma.inventoryTransaction.create({
      data: {
        inventoryItemId: itemId,
        type: input.type,
        quantity: input.quantity,
        note: input.note,
        userId: actor.id,
      },
      include: txInclude,
    }),
  ]);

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
  order: { id: string; orderNumber: number; items: { menuItemId: string; quantity: number }[] },
  actorId: string
): Promise<string[]> {
  const recipeLines = await tx.menuItemIngredient.findMany({
    where: { menuItemId: { in: order.items.map((i) => i.menuItemId) } },
    select: { menuItemId: true, inventoryItemId: true, quantityPerSale: true },
  });

  const saleLines = collapseToSaleLines(order.items, recipeLines);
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
