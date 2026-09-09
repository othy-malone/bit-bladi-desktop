import { AppError } from "../lib/AppError.js";
import * as menuRepository from "../repositories/menuRepository.js";
import { recordAuditLog } from "./auditService.js";
import { toCategoryDto } from "./mappers.js";
import type { CreateCategoryInput, CreateMenuItemInput, UpdateMenuItemInput } from "@bit-bladi/validation";
import type { RequestContext } from "./authService.js";

export async function getMenu() {
  const categories = await menuRepository.findMenu();
  return categories.map(toCategoryDto);
}

export async function getMenuForManagement() {
  const categories = await menuRepository.findMenuForManagement();
  return categories.map(toCategoryDto);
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
