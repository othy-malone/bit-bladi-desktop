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
import { hasPermission } from "@bit-bladi/types";
import type { RequestContext } from "./authService.js";
import type { MenuAvailabilityRow, Role } from "@bit-bladi/types";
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
    where: { id: { in: inventoryItemIds } },
    select: { id: true, name: true, isActive: true },
  });

  // Named, not counted. This used to say "One of those stock items doesn't
  // exist or has been deactivated" and identify none of them, which is
  // useless in front of a five-line recipe — the manager could see the
  // save had failed but not which line to change.
  const byId = new Map(found.map((i) => [i.id, i]));
  const missing = inventoryItemIds.filter((id) => !byId.has(id));
  if (missing.length > 0) {
    throw AppError.badRequest(`${missing.length === 1 ? "A stock item" : "Some stock items"} in that recipe no longer exist`);
  }
  const deactivated = inventoryItemIds.map((id) => byId.get(id)!).filter((i) => !i.isActive);
  if (deactivated.length > 0) {
    const names = deactivated.map((i) => i.name).join(", ");
    throw AppError.badRequest(
      `${names} ${deactivated.length === 1 ? "has" : "have"} been deactivated, so ${
        deactivated.length === 1 ? "it" : "they"
      } can't be used in a recipe. Choose another stock item for that line, or remove it — or reactivate ${
        deactivated.length === 1 ? "it" : "them"
      } on the Stock page first.`
    );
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
  // Same case-insensitive rule as dish names, and for the same reason: the
  // @unique on Category.name is exact, so "Drinks" and "drinks" would both
  // be created and the menu would show two sections that read identically.
  const categories = await menuRepository.findAllCategories();
  const clash = categories.find((c) => nameKey(c.name) === nameKey(input.name));
  if (clash) {
    throw AppError.conflict(`"${clash.name}" is already a menu category`);
  }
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

/**
 * Dish names are compared case- and space-insensitively within a category,
 * mirroring inventoryService.nameKey and for the same reason: the database's
 * own @@unique([categoryId, name]) is exact, so "Chicken" and "chicken" are
 * two rows to SQLite and one dish to whoever is reading the menu.
 *
 * Before this check existed, a duplicate name reached the database and came
 * back as a bare P2002, which the error handler could only report as
 * "Something went wrong" with a reference number — the reported symptom of
 * a dish that could not be renamed (2026-09-18).
 */
const nameKey = (name: string) => name.trim().toLowerCase();

/**
 * The dish already using this name in this category, if any. `exceptId`
 * skips the row being renamed, so saving an item without changing its name
 * never collides with itself.
 *
 * Scoped to the category because that is exactly what the database
 * constraint covers — "Water" may legitimately exist in both Drinks and
 * Extras, and refusing that would be a new restriction nobody asked for.
 */
async function findMenuItemByName(categoryId: string, name: string, exceptId?: string) {
  const key = nameKey(name);
  // A restaurant's menu is a page, not a catalogue — scanning one category
  // in memory is cheaper than the raw-SQL COLLATE query this would
  // otherwise need, and behaves identically on SQLite and Postgres.
  const siblings = await menuRepository.findMenuItemsInCategory(categoryId);
  return siblings.find((i) => nameKey(i.name) === key && i.id !== exceptId) ?? null;
}

export async function createMenuItem(input: CreateMenuItemInput, actorId: string, ctx: RequestContext) {
  const clash = await findMenuItemByName(input.categoryId, input.name);
  if (clash) {
    // Names the existing spelling: the point of the case-insensitive match
    // is that "Chicken" and "chicken" look like different dishes to whoever
    // is typing, so the message has to show which one is already there.
    throw AppError.conflict(
      `"${clash.name}" is already on this category's menu — rename that one, or add this dish to a different category`
    );
  }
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

  // Checked against the category the dish will END UP in, which is not
  // necessarily the one it is in now: moving "Water" into a category that
  // already has a "water" clashes just as surely as renaming it there, and
  // both used to surface as a bare 500.
  const targetCategoryId = input.categoryId ?? existing.categoryId;
  const targetName = input.name ?? existing.name;
  if (input.name !== undefined || input.categoryId !== undefined) {
    const clash = await findMenuItemByName(targetCategoryId, targetName, id);
    if (clash) {
      throw AppError.conflict(
        `"${clash.name}" is already on that category's menu — pick a different name`
      );
    }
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
 * Never allowed on a dish still available for ordering — disable it first,
 * which already removes it from every ordering screen and makes the removal
 * a deliberate two-step act.
 *
 * Order history no longer blocks it (§ deleting a dish that has been
 * ordered, 2026-09-19). It used to: OrderItem.menuItemId was a NOT NULL
 * foreign key, so the dish row had to stay alive purely to satisfy it, and
 * a dish mistyped once and sold once could never be corrected or removed.
 * That column is now nullable with ON DELETE SET NULL, so deleting the dish
 * clears the link and leaves the order line whole — its nameSnapshot and
 * priceSnapshot are what receipts, bills, KOTs and the product report
 * actually render, and nothing anywhere reads back through the relation.
 *
 * Deleting a dish that HAS been sold is owner-only, matching stock items:
 * it is the irreversible one. A never-ordered mistake stays deletable by
 * any manager, exactly as before — this takes nothing away.
 */
export async function deleteMenuItem(
  id: string,
  actor: { id: string; role: Role },
  ctx: RequestContext
) {
  const existing = await menuRepository.findMenuItemById(id);
  if (!existing) {
    throw AppError.notFound("Menu item not found");
  }
  if (existing.isAvailable) {
    throw AppError.conflict("Disable this item before deleting it");
  }

  const orderCount = await menuRepository.countOrderItemsForMenuItem(id);
  if (orderCount > 0 && !hasPermission(actor.role, "DELETE_SOLD_MENU_ITEM")) {
    throw AppError.forbidden(
      `${existing.name} has been sold ${orderCount} time${orderCount === 1 ? "" : "s"} — only the owner can permanently delete a dish with sales history.`
    );
  }

  await menuRepository.deleteMenuItem(id);

  await recordAuditLog({
    userId: actor.id,
    action: "MENU_ITEM_DELETED",
    entityType: "MenuItem",
    entityId: id,
    oldValue: {
      name: existing.name,
      price: existing.price.toString(),
      // Past order lines keep their own name and price; what is recorded
      // here is how much history was pointing at the deleted row, since
      // nothing about the deletion can be undone.
      orderLinesUnlinked: orderCount,
    },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });
}
