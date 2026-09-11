import { prisma } from "../lib/prisma.js";
import { AppError } from "../lib/AppError.js";
import * as menuRepository from "../repositories/menuRepository.js";
import { recordAuditLog } from "./auditService.js";
import { toCategoryDto, toManagedCategoryDto, toManagedMenuItemDto } from "./mappers.js";
import type {
  CreateCategoryInput,
  CreateMenuItemInput,
  SetMenuItemRecipeInput,
  UpdateMenuItemInput,
} from "@bit-bladi/validation";
import type { RequestContext } from "./authService.js";
import type { MenuAvailabilityRow } from "@bit-bladi/types";
import { computeMenuAvailability, notifyStockChanged } from "./inventoryService.js";

export async function getMenu() {
  const categories = await menuRepository.findMenu();
  const availability = await computeMenuAvailability(prisma);
  return categories.map((category) => toCategoryDto(category, availability));
}

export async function getMenuForManagement() {
  const categories = await menuRepository.findMenuForManagement();
  const availability = await computeMenuAvailability(prisma);
  return categories.map((category) => toManagedCategoryDto(category, availability));
}

/** Live sellable counts for every stock-tracked dish — what the waiter screen caps the cart with. */
export async function getMenuAvailability(): Promise<MenuAvailabilityRow[]> {
  const availability = await computeMenuAvailability(prisma);
  return [...availability].map(([menuItemId, availableQuantity]) => ({
    menuItemId,
    availableQuantity,
    isOutOfStock: availableQuantity < 1,
  }));
}

/**
 * A recipe may only reference stock items that exist and are still active.
 * Checked here, when the manager saves the recipe, rather than at sale time
 * — a sale must never fail because of a stale link (applySaleDeduction
 * skips such lines instead).
 */
async function assertLinkableStockItems(inventoryItemIds: string[]) {
  if (inventoryItemIds.length === 0) return;
  const found = await prisma.inventoryItem.findMany({
    where: { id: { in: inventoryItemIds }, isActive: true },
    select: { id: true },
  });
  if (found.length !== inventoryItemIds.length) {
    throw AppError.badRequest("One of those stock items doesn't exist or has been deactivated");
  }
}

/** Replaces a dish's recipe wholesale — an empty list unlinks it from stock entirely. */
export async function setMenuItemRecipe(
  id: string,
  input: SetMenuItemRecipeInput,
  actorId: string,
  ctx: RequestContext
) {
  const existing = await menuRepository.findMenuItemById(id);
  if (!existing) {
    throw AppError.notFound("Menu item not found");
  }
  await assertLinkableStockItems(input.ingredients.map((i) => i.inventoryItemId));

  const updated = await menuRepository.replaceMenuItemRecipe(id, input.ingredients);

  await recordAuditLog({
    userId: actorId,
    action: "MENU_ITEM_RECIPE_SET",
    entityType: "MenuItem",
    entityId: id,
    newValue: { name: existing.name, ingredients: input.ingredients },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  // A new or changed recipe can make the dish sellable, sold out, or untracked.
  notifyStockChanged([]);

  return toManagedMenuItemDto(updated, await computeMenuAvailability(prisma, [id]));
}

export async function createCategory(input: CreateCategoryInput, actorId: string, ctx: RequestContext) {
  const category = await menuRepository.createCategory(input);
  await recordAuditLog({
    userId: actorId,
    action: "MENU_ITEM_CREATED",
    entityType: "Category",
    entityId: category.id,
    newValue: input,
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });
  return category;
}

export async function createMenuItem(input: CreateMenuItemInput, actorId: string, ctx: RequestContext) {
  const item = await menuRepository.createMenuItem(input);
  await recordAuditLog({
    userId: actorId,
    action: "MENU_ITEM_CREATED",
    entityType: "MenuItem",
    entityId: item.id,
    newValue: input,
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });
  return item;
}

export async function updateMenuItem(
  id: string,
  input: UpdateMenuItemInput,
  actorId: string,
  ctx: RequestContext
) {
  const existing = await menuRepository.findMenuItemById(id);
  if (!existing) {
    throw AppError.notFound("Menu item not found");
  }

  const updated = await menuRepository.updateMenuItem(id, input);

  await recordAuditLog({
    userId: actorId,
    action: input.price !== undefined ? "PRICE_CHANGED" : "MENU_ITEM_UPDATED",
    entityType: "MenuItem",
    entityId: id,
    oldValue: { name: existing.name, price: existing.price.toString(), isAvailable: existing.isAvailable },
    newValue: input,
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  return updated;
}

/**
 * Never allowed on an item still available for ordering (disable it first —
 * that alone already removes it from every ordering screen) and never
 * allowed once it has real order history, which would corrupt receipts and
 * reports referencing it — those already store their own name/price
 * snapshot independent of this row, but the row itself is still the FK
 * target OrderItem.menuItemId points at, so deleting it would break every
 * past order that included it. A mistakenly-created item that was never
 * actually ordered has no such history and can be removed outright.
 */
export async function deleteMenuItem(id: string, actorId: string, ctx: RequestContext) {
  const existing = await menuRepository.findMenuItemById(id);
  if (!existing) {
    throw AppError.notFound("Menu item not found");
  }
  if (existing.isAvailable) {
    throw AppError.conflict("Disable this item before deleting it");
  }
  const orderCount = await menuRepository.countOrderItemsForMenuItem(id);
  if (orderCount > 0) {
    throw AppError.conflict(
      "This item has been ordered before, so it can't be deleted — its order history depends on it. It can stay disabled."
    );
  }

  await menuRepository.deleteMenuItem(id);

  await recordAuditLog({
    userId: actorId,
    action: "MENU_ITEM_DELETED",
    entityType: "MenuItem",
    entityId: id,
    oldValue: { name: existing.name, price: existing.price.toString() },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });
}
