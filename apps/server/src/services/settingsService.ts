import { prisma } from "../lib/prisma.js";
import type { RestaurantSettings } from "@prisma/client";
import type { ReceiptPriceMode, RestaurantSettingsDto } from "@bit-bladi/types";
import type { UpdateSettingsInput } from "@bit-bladi/validation";
import { recordAuditLog } from "./auditService.js";
import type { RequestContext } from "./authService.js";

/**
 * The public settings shape. The backup folder (backupCopyDir) is
 * deliberately NOT in here — GET /settings needs no sign-in, and where the
 * restaurant keeps its backups is a manager-only detail (see
 * backupService.getBackupStatus).
 */
function toDto(settings: RestaurantSettings): RestaurantSettingsDto {
  return {
    name: settings.name,
    phone: settings.phone,
    address: settings.address,
    hours: JSON.parse(settings.hours),
    socials: JSON.parse(settings.socials),
    kotShowLogo: settings.kotShowLogo,
    receiptPriceMode: settings.receiptPriceMode === "UNIT_PRICE" ? "UNIT_PRICE" : ("LINE_TOTAL" as ReceiptPriceMode),
    idleLogoutMinutes: settings.idleLogoutMinutes,
    businessDayWarnHours: settings.businessDayWarnHours,
  };
}

/** Public, unauthenticated — the website reads the same singleton row the POS would use for receipts/branding. */
export async function getSettings(): Promise<RestaurantSettingsDto> {
  const settings = await prisma.restaurantSettings.findUniqueOrThrow({ where: { id: "default" } });
  return toDto(settings);
}

/**
 * A manager only ever changes one or two fields at a time, so this merges
 * onto the existing row (including merging into the existing hours/socials
 * JSON objects key-by-key) rather than requiring the whole record — see
 * updateSettingsSchema, where every field is optional.
 */
export async function updateSettings(
  input: UpdateSettingsInput,
  actor: { id: string },
  ctx: RequestContext
): Promise<RestaurantSettingsDto> {
  const existing = await prisma.restaurantSettings.findUniqueOrThrow({ where: { id: "default" } });

  const nextHours = input.hours
    ? JSON.stringify({ ...JSON.parse(existing.hours), ...input.hours })
    : undefined;
  const nextSocials = input.socials
    ? JSON.stringify({ ...JSON.parse(existing.socials), ...input.socials })
    : undefined;

  const updated = await prisma.restaurantSettings.update({
    where: { id: "default" },
    data: {
      name: input.name,
      phone: input.phone,
      address: input.address,
      hours: nextHours,
      socials: nextSocials,
      kotShowLogo: input.kotShowLogo,
      receiptPriceMode: input.receiptPriceMode,
      backupCopyDir: input.backupCopyDir,
      idleLogoutMinutes: input.idleLogoutMinutes,
      businessDayWarnHours: input.businessDayWarnHours,
    },
  });

  await recordAuditLog({
    userId: actor.id,
    action: "SETTINGS_UPDATED",
    entityType: "RestaurantSettings",
    entityId: "default",
    oldValue: { ...toDto(existing), backupCopyDir: existing.backupCopyDir },
    newValue: { ...toDto(updated), backupCopyDir: updated.backupCopyDir },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  return toDto(updated);
}
