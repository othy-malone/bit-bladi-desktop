import type { PrismaClient } from "@prisma/client";
import { ONLINE_TABLE_NUMBER } from "@bit-bladi/types";

/**
 * The one controlled pseudo-table that carries online orders, and the
 * payment method for an order the customer already paid for on the delivery
 * platform (§ Online ordering, 2026-09-18).
 *
 * 20260918090000_add_online_orders already inserts both, so on a real
 * installation this finds them and does nothing. It exists because not every
 * database this code runs against is built from migrations: the test suite
 * builds test.db with `prisma db push`, which applies the schema but no
 * migration's data. Making the records a startup invariant rather than seed
 * data means the Online tile is never missing, whichever way the database
 * was created.
 *
 * Idempotent by the existing UNIQUE columns (RestaurantTable.number,
 * PaymentMethod.code) and safe to run on every boot. `update: {}` on purpose:
 * if an owner has renamed the label or disabled the method, that is their
 * decision and this must not undo it.
 */
export async function ensureOnlineOrderRecords(prisma: PrismaClient): Promise<void> {
  await prisma.restaurantTable.upsert({
    where: { number: ONLINE_TABLE_NUMBER },
    update: {},
    create: { number: ONLINE_TABLE_NUMBER, capacity: 0, kind: "ONLINE" },
  });

  await prisma.paymentMethod.upsert({
    where: { code: "ONLINE" },
    update: {},
    create: { code: "ONLINE", label: "Paid Online" },
  });
}
