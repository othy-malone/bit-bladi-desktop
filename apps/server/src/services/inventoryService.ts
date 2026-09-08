import { prisma } from "../lib/prisma.js";
import { AppError } from "../lib/AppError.js";
import { recordAuditLog } from "./auditService.js";
import { toInventoryItemDto, toInventoryTransactionDto } from "./mappers.js";
import type { RequestContext } from "./authService.js";
import type {
  CreateInventoryItemInput,
  RecordInventoryTransactionInput,
  UpdateInventoryItemInput,
} from "@bit-bladi/validation";
import type { InventoryItemDto, InventoryTransactionDto } from "@bit-bladi/types";

const txInclude = { inventoryItem: true, user: true } as const;

export async function listItems(includeInactive: boolean): Promise<InventoryItemDto[]> {
  const items = await prisma.inventoryItem.findMany({
    where: includeInactive ? undefined : { isActive: true },
    orderBy: { name: "asc" },
  });
  return items.map(toInventoryItemDto);
}

export async function createItem(
  input: CreateInventoryItemInput,
  actor: { id: string },
  ctx: RequestContext
): Promise<InventoryItemDto> {
  const existing = await prisma.inventoryItem.findUnique({ where: { name: input.name } });
  if (existing) {
    if (existing.isActive) {
      throw AppError.conflict("An inventory item with this name already exists");
    }
    // Reactivating a previously-deactivated item preserves its transaction
    // history — matches ExpenseCategory's reactivate-on-recreate pattern.
    const reactivated = await prisma.inventoryItem.update({
      where: { id: existing.id },
      data: { isActive: true, unit: input.unit, lowStockThreshold: input.lowStockThreshold },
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
    data: { name: input.name, unit: input.unit, lowStockThreshold: input.lowStockThreshold },
  });

  await recordAuditLog({
    userId: actor.id,
    action: "INVENTORY_ITEM_CREATED",
    entityType: "InventoryItem",
    entityId: item.id,
    newValue: { name: input.name, unit: input.unit },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  return toInventoryItemDto(item);
}

async function findItemOrThrow(id: string) {
  const item = await prisma.inventoryItem.findUnique({ where: { id } });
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

  const updated = await prisma.inventoryItem.update({
    where: { id },
    data: {
      name: input.name,
      unit: input.unit,
      lowStockThreshold: input.lowStockThreshold,
      isActive: input.isActive,
    },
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
    prisma.inventoryItem.update({ where: { id: itemId }, data: { quantityOnHand: newQuantity } }),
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

  return { item: toInventoryItemDto(updatedItem), transaction: toInventoryTransactionDto(transaction) };
}
