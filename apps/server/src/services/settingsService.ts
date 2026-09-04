import { prisma } from "../lib/prisma.js";
import type { RestaurantSettingsDto } from "@bit-bladi/types";

/** Public, unauthenticated — the website reads the same singleton row the POS would use for receipts/branding. */
export async function getSettings(): Promise<RestaurantSettingsDto> {
  const settings = await prisma.restaurantSettings.findUniqueOrThrow({ where: { id: "default" } });
  return {
    name: settings.name,
    phone: settings.phone,
    address: settings.address,
    hours: JSON.parse(settings.hours),
    socials: JSON.parse(settings.socials),
  };
}
