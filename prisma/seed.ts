import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";

const prisma = new PrismaClient();

/**
 * Development seed data (§40). These credentials are for local development
 * only — never reuse them anywhere near production. Rotate/replace them
 * (and rehash) before any real deployment.
 */
const DEV_USERS = [
  // These pass the PIN policy (packages/validation/src/pin.ts): owners and
  // managers use 6 digits, and no repeats/runs/years — the old 1111/2222/…
  // dev PINs would now each be forced to change at sign-in.
  { name: "Owner Akol", email: "owner@bitbladi.dev", pin: "418263", role: "OWNER" },
  { name: "Manager Deng", email: "manager@bitbladi.dev", pin: "527194", role: "MANAGER" },
  { name: "Cashier Nyibol", email: "cashier@bitbladi.dev", pin: "3790", role: "CASHIER" },
  { name: "Waiter Mary", email: "waiter@bitbladi.dev", pin: "4862", role: "WAITER" },
] as const;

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
  // Already paid on the delivery platform — revenue, never drawer money.
  { code: "ONLINE", label: "Paid Online" },
];

async function main() {
  console.log("Seeding users...");
  const usersByEmail = new Map<string, { id: string }>();
  for (const u of DEV_USERS) {
    const pinHash = await bcrypt.hash(u.pin, 10);
    const user = await prisma.user.upsert({
      where: { email: u.email },
      // Re-running the seed must reset the PIN too, not just leave whatever
      // an existing row already had (e.g. the empty default the pinHash
      // migration backfilled onto pre-existing users).
      update: { pinHash },
      create: { name: u.name, email: u.email, pinHash, role: u.role },
    });
    usersByEmail.set(u.email, user);
  }

  console.log("Seeding tables...");
  for (const t of TABLES) {
    await prisma.restaurantTable.upsert({
      where: { number: t.number },
      update: {},
      create: { number: t.number, capacity: t.capacity },
    });
  }

  console.log("Seeding menu...");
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
        create: {
          categoryId: category.id,
          name: item.name,
          description: item.description,
          price: item.price,
        },
      });
    }
  }

  console.log("Seeding payment methods...");
  for (const pm of PAYMENT_METHODS) {
    await prisma.paymentMethod.upsert({
      where: { code: pm.code },
      update: {},
      create: pm,
    });
  }

  console.log("Seeding counters...");
  await prisma.counter.upsert({
    where: { key: "order_number" },
    update: {},
    create: { key: "order_number", value: 1000 },
  });
  await prisma.counter.upsert({
    where: { key: "receipt_number" },
    update: {},
    create: { key: "receipt_number", value: 5000 },
  });
  await prisma.counter.upsert({
    where: { key: "bill_number" },
    update: {},
    create: { key: "bill_number", value: 0 },
  });
  await prisma.counter.upsert({
    where: { key: "shift_number" },
    update: {},
    create: { key: "shift_number", value: 0 },
  });

  console.log("Seeding restaurant settings...");
  await prisma.restaurantSettings.upsert({
    where: { id: "default" },
    update: {},
    create: {
      id: "default",
      name: "Bit Bladi",
      phone: "+254 700 000000",
      address: "Nairobi, Kenya",
      hours: JSON.stringify({
        mon: "10:00-22:00",
        tue: "10:00-22:00",
        wed: "10:00-22:00",
        thu: "10:00-22:00",
        fri: "10:00-23:00",
        sat: "10:00-23:00",
        sun: "12:00-21:00",
      }),
      socials: JSON.stringify({ instagram: "", facebook: "" }),
    },
  });

  console.log("Opening a business day...");
  const owner = usersByEmail.get("owner@bitbladi.dev")!;
  const openDay = await prisma.businessDay.findFirst({ where: { isClosed: false } });
  if (!openDay) {
    await prisma.businessDay.create({ data: { openedById: owner.id } });
  }

  console.log("\nSeed complete. Development PINs (do not use in production):");
  for (const u of DEV_USERS) {
    console.log(`  ${u.role.padEnd(8)} ${u.name} — PIN ${u.pin}`);
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
