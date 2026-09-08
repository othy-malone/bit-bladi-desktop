import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import type { PrismaClient } from "@prisma/client";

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
];

function randomPin(): string {
  return crypto.randomInt(0, 10000).toString().padStart(4, "0");
}

/**
 * Runs once, only when the database has zero users — i.e. the very first
 * launch of a freshly installed standalone copy. Unlike prisma/seed.ts
 * (development only, fixed 1111/2222/3333/4444 PINs), this creates exactly
 * one Owner account with a randomly generated PIN so a real install never
 * ships a guessable default credential. The PIN is written to a text file
 * in the app's data directory and logged, since there is no UI yet to
 * display it (the Owner uses it for the very first login, then should
 * create real staff accounts and can change it from there).
 */
export async function runFirstRunSeedIfNeeded(prisma: PrismaClient, appDataDir: string): Promise<void> {
  const userCount = await prisma.user.count();
  if (userCount > 0) return;

  console.log("First run detected (no users in database) — seeding starter data...");

  const ownerPin = randomPin();
  const pinHash = await bcrypt.hash(ownerPin, 10);
  const owner = await prisma.user.create({
    data: { name: "Owner", email: "owner@local.bitbladi", pinHash, role: "OWNER" },
  });

  for (const t of TABLES) {
    await prisma.restaurantTable.upsert({
      where: { number: t.number },
      update: {},
      create: { number: t.number, capacity: t.capacity },
    });
  }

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

  await prisma.businessDay.create({ data: { openedById: owner.id } });

  const credsPath = path.join(appDataDir, "FIRST-RUN-OWNER-PIN.txt");
  const message =
    `Bit Bladi — first run setup\n\n` +
    `Owner login PIN: ${ownerPin}\n\n` +
    `Use this PIN once to log in as Owner, then go to Users and create real\n` +
    `staff accounts (and change this PIN) — menu items, tables, and payment\n` +
    `methods have been pre-filled with starter data you can edit from Manager.\n\n` +
    `Delete this file once you've logged in and set things up.\n`;
  fs.writeFileSync(credsPath, message, { mode: 0o600 });

  console.log(`First-run Owner PIN: ${ownerPin} (also written to ${credsPath})`);
}
