import type { PrismaClient } from "@prisma/client";
import { ensureOnlineOrderRecords } from "./onlineOrders.js";

const TABLES = [
  { number: "T01", capacity: 2 },
  { number: "T02", capacity: 4 },
  { number: "T03", capacity: 4 },
  { number: "T04", capacity: 6 },
  { number: "T05", capacity: 2 },
  { number: "T06", capacity: 4 },
  { number: "T07", capacity: 4 },
  { number: "T08", capacity: 8 },
];

const MENU: Record<string, { name: string; price: number; description?: string }[]> = {
  Soups: [
    { name: "Kuku Soup", price: 300, description: "Traditional South Sudanese chicken soup" },
    { name: "Vegetable Soup", price: 250 },
  ],
  Grills: [
    { name: "Chicken", price: 500 },
    { name: "½ Chicken", price: 300 },
    { name: "Full Chicken", price: 900 },
    { name: "Beef", price: 600 },
    { name: "Beef Burger", price: 800 },
  ],
  "Main Dishes": [
    { name: "Ful Medames", price: 350, description: "Slow-cooked fava beans" },
    { name: "Kisra with Stew", price: 400 },
    { name: "Chips", price: 200 },
  ],
  Drinks: [
    { name: "Soda", price: 100 },
    { name: "Water", price: 50 },
    { name: "Fresh Juice", price: 200 },
  ],
};

const PAYMENT_METHODS = [
  { code: "CASH", label: "Cash" },
  { code: "MPESA", label: "M-Pesa" },
  { code: "CARD", label: "Card" },
  // An online order the customer already paid for on the delivery platform.
  // Revenue, but never money in the drawer — see domain/paymentRails.ts.
  { code: "ONLINE", label: "Paid Online" },
];

/**
 * Runs only while the database has no users — the very first launch of a
 * freshly installed standalone copy (every step is an idempotent upsert, so
 * running it again before setup finishes is harmless). It fills in starter
 * tables, menu, payment methods, counters and settings.
 *
 * It deliberately creates NO account and writes NO file. The Owner account
 * is created on the POS screen at first launch (POST /auth/setup →
 * bootstrap/firstOwner.ts), with a PIN only that person ever knows; that
 * step also opens the first business day. (Until 2026-09-11 this generated a
 * random Owner PIN and wrote it to a plain-text file — legacyPinFile.ts
 * retires any such file left on an existing install.)
 */
export async function runFirstRunSeedIfNeeded(prisma: PrismaClient): Promise<void> {
  const userCount = await prisma.user.count();
  if (userCount > 0) return;

  console.log("First run detected (no accounts yet) — preparing starter data. The Owner account is created on the POS screen.");

  for (const t of TABLES) {
    await prisma.restaurantTable.upsert({
      where: { number: t.number },
      update: {},
      create: { number: t.number, capacity: t.capacity },
    });
  }

  // The ONLINE pseudo-table and payment method. Also ensured on every
  // server start (bootstrap/onlineOrders.ts) so an existing install gets
  // them too — this only covers a brand-new one.
  await ensureOnlineOrderRecords(prisma);

  let sortOrder = 0;
  for (const [categoryName, items] of Object.entries(MENU)) {
    const category = await prisma.category.upsert({
      where: { name: categoryName },
      update: {},
      create: { name: categoryName, sortOrder: sortOrder++ },
    });
    for (const item of items) {
      await prisma.menuItem.upsert({
        where: { categoryId_name: { categoryId: category.id, name: item.name } },
        update: {},
        create: { categoryId: category.id, name: item.name, description: item.description, price: item.price },
      });
    }
  }

  for (const pm of PAYMENT_METHODS) {
    await prisma.paymentMethod.upsert({ where: { code: pm.code }, update: {}, create: pm });
  }

  await prisma.counter.upsert({ where: { key: "order_number" }, update: {}, create: { key: "order_number", value: 1000 } });
  await prisma.counter.upsert({ where: { key: "receipt_number" }, update: {}, create: { key: "receipt_number", value: 5000 } });
  await prisma.counter.upsert({ where: { key: "bill_number" }, update: {}, create: { key: "bill_number", value: 0 } });
  await prisma.counter.upsert({ where: { key: "shift_number" }, update: {}, create: { key: "shift_number", value: 0 } });

  await prisma.restaurantSettings.upsert({
    where: { id: "default" },
    update: {},
    create: {
      id: "default",
      name: "Bit Bladi",
      phone: "",
      address: "",
      hours: JSON.stringify({}),
      socials: JSON.stringify({}),
    },
  });
}
