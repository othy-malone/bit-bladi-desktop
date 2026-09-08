import fs from "node:fs/promises";
import path from "node:path";
import { prisma } from "../lib/prisma.js";
import { AppError } from "../lib/AppError.js";
import { recordAuditLog } from "./auditService.js";
import { toMenuItemDto } from "./mappers.js";
import type { RequestContext } from "./authService.js";

const CONTENT_TYPE_EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};
const EXTENSION_CONTENT_TYPES = Object.fromEntries(
  Object.entries(CONTENT_TYPE_EXTENSIONS).map(([type, ext]) => [ext, type])
);

/**
 * Same PRAGMA-based "wherever the live database file actually is" derivation
 * as backupService.backupDir — correct for both the standalone desktop
 * build (database in that Windows user's AppData) and a plain LAN/dev
 * checkout, without a separate env var (see backupService's own doc comment
 * for why a plain path.resolve() on DATABASE_URL isn't safe here).
 */
async function menuImagesDir(): Promise<string> {
  const rows = await prisma.$queryRawUnsafe<{ name: string; file: string }[]>("PRAGMA database_list");
  const main = rows.find((r) => r.name === "main");
  if (!main?.file) {
    throw AppError.badRequest("Could not determine the live database's file path");
  }
  const dir = path.join(path.dirname(path.resolve(main.file)), "uploads", "menu-images");
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

/**
 * The URL stored on MenuItem.imageUrl for a locally-uploaded photo — a
 * servable API path, not a real external URL (createMenuItemSchema still
 * allows pasting a real external one at creation time, but that would only
 * ever load with internet access, which this app can't assume — uploading
 * a local file through here is the offline-safe path and what the UI
 * actually offers).
 */
function servablePath(itemId: string): string {
  return `/menu/items/${itemId}/image`;
}

/**
 * Saves a manager-uploaded photo for a menu item, replacing any previous
 * one (a re-upload overwrites, it never accumulates orphaned files — every
 * existing `<itemId>.*` in the images dir is removed first, since the file
 * extension can legitimately change between uploads).
 */
export async function saveMenuItemImage(
  itemId: string,
  contentType: string,
  bytes: Buffer,
  actorId: string,
  ctx: RequestContext
) {
  const item = await prisma.menuItem.findUnique({ where: { id: itemId } });
  if (!item) {
    throw AppError.notFound("Menu item not found");
  }
  const ext = CONTENT_TYPE_EXTENSIONS[contentType];
  if (!ext) {
    throw AppError.badRequest("Unsupported image type — use JPEG, PNG, or WebP");
  }
  if (bytes.length === 0) {
    throw AppError.badRequest("The uploaded image was empty");
  }

  const dir = await menuImagesDir();
  const existing = await fs.readdir(dir);
  await Promise.all(
    existing
      .filter((f) => f.startsWith(`${itemId}.`))
      .map((f) => fs.unlink(path.join(dir, f)).catch(() => undefined))
  );
  await fs.writeFile(path.join(dir, `${itemId}.${ext}`), bytes);

  const updated = await prisma.menuItem.update({
    where: { id: itemId },
    data: { imageUrl: servablePath(itemId) },
  });

  await recordAuditLog({
    userId: actorId,
    action: "MENU_ITEM_IMAGE_UPDATED",
    entityType: "MenuItem",
    entityId: itemId,
    newValue: { name: item.name, bytes: bytes.length, contentType },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  return toMenuItemDto(updated);
}

/** Reads a menu item's photo straight off disk by id — doesn't trust MenuItem.imageUrl's exact string, just whether a `<itemId>.*` file exists, so it can't drift out of sync with what's actually on disk. */
export async function getMenuItemImage(itemId: string): Promise<{ contentType: string; bytes: Buffer } | null> {
  const dir = await menuImagesDir();
  const files = await fs.readdir(dir).catch(() => [] as string[]);
  const match = files.find((f) => f.startsWith(`${itemId}.`));
  if (!match) return null;

  const ext = match.slice(match.lastIndexOf(".") + 1);
  const contentType = EXTENSION_CONTENT_TYPES[ext];
  if (!contentType) return null;

  const bytes = await fs.readFile(path.join(dir, match));
  return { contentType, bytes };
}

/** Removes a menu item's photo and clears the field — the one place a manager can undo an upload without pasting over it with something else. */
export async function deleteMenuItemImage(itemId: string, actorId: string, ctx: RequestContext) {
  const item = await prisma.menuItem.findUnique({ where: { id: itemId } });
  if (!item) {
    throw AppError.notFound("Menu item not found");
  }
  const dir = await menuImagesDir();
  const files = await fs.readdir(dir).catch(() => [] as string[]);
  await Promise.all(
    files.filter((f) => f.startsWith(`${itemId}.`)).map((f) => fs.unlink(path.join(dir, f)).catch(() => undefined))
  );
  const updated = await prisma.menuItem.update({ where: { id: itemId }, data: { imageUrl: null } });
  await recordAuditLog({
    userId: actorId,
    action: "MENU_ITEM_IMAGE_REMOVED",
    entityType: "MenuItem",
    entityId: itemId,
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });
  return toMenuItemDto(updated);
}
