import { afterAll, beforeAll, describe, expect, it } from "vitest";
import bcrypt from "bcryptjs";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { ensureDefaultCategories } from "../src/services/inventoryService.js";

const app = createApp();

// Distinct PIN range — see printer.test.ts for why every test PIN in the
// suite must be unique (test.db is shared and never reset between files).
const WAITER = { email: "stock-waiter@bitbladi.dev", pin: "1901" };
const MANAGER = { email: "stock-manager@bitbladi.dev", pin: "1902" };
const CASHIER = { email: "stock-cashier@bitbladi.dev", pin: "1903" };

let waiterToken: string;
let managerToken: string;
let cashierToken: string;
let waterMenuItemId: string;
let unlinkedMenuItemId: string;
let waterStockItemId: string;
let tableCounter = 0;

async function login(actor: { email: string; pin: string }) {
  const res = await request(app).post("/api/v1/auth/login").send(actor);
  return res.body.data.accessToken as string;
}

/** A fresh table per order keeps each scenario independent of table/session state. */
async function freshTable() {
  tableCounter += 1;
  const table = await prisma.restaurantTable.create({
    data: { number: `STOCK-${tableCounter}`, capacity: 4 },
  });
  return table.id;
}

async function sendOrder(menuItemId: string, quantity: number, idempotencyKey?: string) {
  const tableId = await freshTable();
  const res = await request(app)
    .post("/api/v1/orders")
    .set("Authorization", `Bearer ${waiterToken}`)
    .send({ tableId, items: [{ menuItemId, quantity }], idempotencyKey });
  return { res, tableId };
}

async function onHand(itemId = waterStockItemId): Promise<number> {
  const res = await request(app)
    .get("/api/v1/inventory/items")
    .set("Authorization", `Bearer ${managerToken}`);
  const item = res.body.data.find((i: { id: string }) => i.id === itemId);
  return Number(item.quantityOnHand);
}

async function ledgerFor(itemId = waterStockItemId) {
  const res = await request(app)
    .get(`/api/v1/inventory/transactions?itemId=${itemId}`)
    .set("Authorization", `Bearer ${managerToken}`);
  return res.body.data as { type: string; quantity: string; orderNumber: number | null }[];
}

beforeAll(async () => {
  const waiterPinHash = await bcrypt.hash(WAITER.pin, 10);
  const managerPinHash = await bcrypt.hash(MANAGER.pin, 10);
  const cashierPinHash = await bcrypt.hash(CASHIER.pin, 10);
  await prisma.user.create({ data: { name: "Stock Waiter", email: WAITER.email, pinHash: waiterPinHash, role: "WAITER" } });
  const manager = await prisma.user.create({
    data: { name: "Stock Manager", email: MANAGER.email, pinHash: managerPinHash, role: "MANAGER" },
  });
  await prisma.user.create({ data: { name: "Stock Cashier", email: CASHIER.email, pinHash: cashierPinHash, role: "CASHIER" } });

  // Orders need an open business day, the counters, and payment methods —
  // self-sufficient regardless of which test file runs first.
  const existingDay = await prisma.businessDay.findFirst({ where: { isClosed: false } });
  if (!existingDay) {
    await prisma.businessDay.create({ data: { openedById: manager.id } });
  }
  await prisma.counter.upsert({ where: { key: "order_number" }, update: {}, create: { key: "order_number", value: 60000 } });
  await prisma.counter.upsert({ where: { key: "bill_number" }, update: {}, create: { key: "bill_number", value: 0 } });
  await prisma.counter.upsert({ where: { key: "receipt_number" }, update: {}, create: { key: "receipt_number", value: 80000 } });
  for (const [code, label] of [["CASH", "Cash"], ["MPESA", "M-Pesa"], ["CARD", "Card"]] as const) {
    await prisma.paymentMethod.upsert({ where: { code }, update: {}, create: { code, label } });
  }

  await ensureDefaultCategories();
  const drinks = await prisma.inventoryCategory.findUniqueOrThrow({ where: { name: "Drinks" } });
  const waterStock = await prisma.inventoryItem.create({
    data: { name: "Water (deduction test)", unit: "bottles", categoryId: drinks.id, lowStockThreshold: 24 },
  });
  waterStockItemId = waterStock.id;

  const menuCategory = await prisma.category.create({ data: { name: "Stock Test Drinks" } });
  const water = await prisma.menuItem.create({
    data: { categoryId: menuCategory.id, name: "Water (deduction test)", price: 50 },
  });
  await prisma.menuItemIngredient.create({
    data: { menuItemId: water.id, inventoryItemId: waterStock.id, quantityPerSale: 1 },
  });
  waterMenuItemId = water.id;
  const soup = await prisma.menuItem.create({
    data: { categoryId: menuCategory.id, name: "Unlinked Soup", price: 500 },
  });
  unlinkedMenuItemId = soup.id;

  waiterToken = await login(WAITER);
  managerToken = await login(MANAGER);
  cashierToken = await login(CASHIER);
}, 60_000);

afterAll(async () => {
  await prisma.$disconnect();
});

describe("Automatic stock deduction — the Water scenario", () => {
  it("200 in, sell 10 → 190, sell 20 → 170, cancel the 10 → 180", async () => {
    // Stock in 200, by hand, exactly as a manager would on the Stock page.
    await request(app)
      .post(`/api/v1/inventory/items/${waterStockItemId}/transactions`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ type: "STOCK_IN", quantity: 200, note: "Initial delivery" });
    expect(await onHand()).toBe(200);

    // Customer orders 10 bottles.
    const first = await sendOrder(waterMenuItemId, 10);
    expect(first.res.status).toBe(201);
    expect(await onHand()).toBe(190);

    // A second table orders 20.
    const second = await sendOrder(waterMenuItemId, 20);
    expect(second.res.status).toBe(201);
    expect(await onHand()).toBe(170);

    // The 10-bottle order is cancelled — those bottles come back.
    const cancel = await request(app)
      .post(`/api/v1/orders/${first.res.body.data.order.id}/cancel-request`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ reason: "Customer changed their mind" });
    expect(cancel.status).toBe(201);
    expect(await onHand()).toBe(180);

    // The ledger tells the whole story, each sale row naming its order.
    const ledger = await ledgerFor();
    const sales = ledger.filter((t) => t.type === "SALE");
    const reversals = ledger.filter((t) => t.type === "SALE_REVERSED");
    expect(sales.map((s) => s.quantity).sort()).toEqual(["10", "20"]);
    expect(reversals).toHaveLength(1);
    expect(reversals[0]!.quantity).toBe("10");
    expect(sales.every((s) => s.orderNumber !== null)).toBe(true);
  });

  it("voiding the payment on a served order does NOT restore stock", async () => {
    const before = await onHand();

    const { res, tableId } = await sendOrder(waterMenuItemId, 5);
    const orderId = res.body.data.order.id;
    expect(await onHand()).toBe(before - 5);

    // Print the bill (payment is gated on it), open it, settle it.
    await request(app).post(`/api/v1/tables/${tableId}/bill/print`).set("Authorization", `Bearer ${waiterToken}`);
    const bill = await request(app)
      .post("/api/v1/bills")
      .set("Authorization", `Bearer ${cashierToken}`)
      .send({ tableId });
    const billId = bill.body.data.bill.id;
    const payment = await request(app)
      .post("/api/v1/payments")
      .set("Authorization", `Bearer ${cashierToken}`)
      .send({ billId, amount: Number(bill.body.data.bill.total), methodCode: "CASH" });
    expect(payment.status).toBe(201);

    const voided = await request(app)
      .post(`/api/v1/payments/${payment.body.data.payment.id}/void`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ reason: "Cashier keyed the wrong amount" });
    expect(voided.status).toBe(200);

    // The water was drunk — a money correction must not put it back.
    expect(await onHand()).toBe(before - 5);
    const reversalsForOrder = (await ledgerFor()).filter(
      (t) => t.type === "SALE_REVERSED" && t.orderNumber === res.body.data.order.orderNumber
    );
    expect(reversalsForOrder).toHaveLength(0);

    // Cancelling that same order afterwards still returns the stock once.
    await request(app)
      .post(`/api/v1/orders/${orderId}/cancel-request`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ reason: "Order cancelled after payment correction" });
    expect(await onHand()).toBe(before);
  });
});

describe("Automatic stock deduction — duplicate protection", () => {
  it("replaying the same idempotency key deducts only once", async () => {
    const before = await onHand();
    const key = `stock-idem-${Date.now()}`;

    const first = await sendOrder(waterMenuItemId, 3, key);
    expect(first.res.status).toBe(201);
    expect(await onHand()).toBe(before - 3);

    // Same key again — a double-click, or a client retry on a flaky link.
    const replay = await request(app)
      .post("/api/v1/orders")
      .set("Authorization", `Bearer ${waiterToken}`)
      .send({ tableId: await freshTable(), items: [{ menuItemId: waterMenuItemId, quantity: 3 }], idempotencyKey: key });
    expect(replay.status).toBe(201);
    expect(replay.body.data.order.id).toBe(first.res.body.data.order.id);

    expect(await onHand()).toBe(before - 3); // not -6
  });

  it("cancelling the same order twice restores stock only once", async () => {
    const before = await onHand();
    const { res } = await sendOrder(waterMenuItemId, 4);
    const orderId = res.body.data.order.id;
    expect(await onHand()).toBe(before - 4);

    const firstCancel = await request(app)
      .post(`/api/v1/orders/${orderId}/cancel-request`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ reason: "First cancellation" });
    expect(firstCancel.status).toBe(201);
    expect(await onHand()).toBe(before);

    const secondCancel = await request(app)
      .post(`/api/v1/orders/${orderId}/cancel-request`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ reason: "Second cancellation attempt" });
    expect(secondCancel.status).toBe(409);
    expect(await onHand()).toBe(before); // not before + 4
  });
});

describe("Automatic stock deduction — edge cases", () => {
  // Replaces the earlier "a sale is never blocked by insufficient stock —
  // it goes negative" rule (product decision 2026-09-11: out-of-stock
  // items must not be sold, and stock must never become negative).
  it("an order needing more than is on hand is refused whole — stock never goes negative", async () => {
    const drinks = await prisma.inventoryCategory.findUniqueOrThrow({ where: { name: "Drinks" } });
    const scarce = await prisma.inventoryItem.create({
      data: { name: "Scarce Soda (deduction test)", unit: "bottles", categoryId: drinks.id, quantityOnHand: 2 },
    });
    const menuCategory = await prisma.category.findFirstOrThrow({ where: { name: "Stock Test Drinks" } });
    const scarceMenuItem = await prisma.menuItem.create({
      data: { categoryId: menuCategory.id, name: "Scarce Soda (deduction test)", price: 100 },
    });
    await prisma.menuItemIngredient.create({
      data: { menuItemId: scarceMenuItem.id, inventoryItemId: scarce.id, quantityPerSale: 1 },
    });

    // 2 on the shelf, customer orders 5 — refused, nothing moves.
    const { res } = await sendOrder(scarceMenuItem.id, 5);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("OUT_OF_STOCK");
    expect(res.body.error.message).toContain("Only 2 Scarce Soda (deduction test) left");
    expect(await onHand(scarce.id)).toBe(2);

    // Selling exactly what's there still works, and lands on zero, not below.
    const exact = await sendOrder(scarceMenuItem.id, 2);
    expect(exact.res.status).toBe(201);
    expect(await onHand(scarce.id)).toBe(0);

    // The manual guard is unchanged — a person still can't go below zero.
    const manual = await request(app)
      .post(`/api/v1/inventory/items/${scarce.id}/transactions`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ type: "STOCK_OUT", quantity: 1 });
    expect(manual.status).toBe(400);
  });

  it("multiplies by quantityPerSale when a dish uses more than one unit", async () => {
    const drinks = await prisma.inventoryCategory.findUniqueOrThrow({ where: { name: "Drinks" } });
    const jug = await prisma.inventoryItem.create({
      data: { name: "Jug Water (deduction test)", unit: "bottles", categoryId: drinks.id, quantityOnHand: 100 },
    });
    const menuCategory = await prisma.category.findFirstOrThrow({ where: { name: "Stock Test Drinks" } });
    const jugMenuItem = await prisma.menuItem.create({
      data: { categoryId: menuCategory.id, name: "Water Jug (3 bottles)", price: 150 },
    });
    await prisma.menuItemIngredient.create({
      data: { menuItemId: jugMenuItem.id, inventoryItemId: jug.id, quantityPerSale: 3 },
    });

    await sendOrder(jugMenuItem.id, 4); // 4 jugs × 3 bottles = 12
    expect(await onHand(jug.id)).toBe(88);
  });

  it("an unlinked menu item sells normally and writes no inventory rows at all", async () => {
    const before = await prisma.inventoryTransaction.count();
    const { res } = await sendOrder(unlinkedMenuItemId, 2);
    expect(res.status).toBe(201);
    expect(await prisma.inventoryTransaction.count()).toBe(before);
  });

  it("keeps the manual ledger and the automatic one in the same history, distinguishable by source", async () => {
    const ledger = await ledgerFor();
    const manualRows = ledger.filter((t) => t.orderNumber === null);
    const automaticRows = ledger.filter((t) => t.orderNumber !== null);
    expect(manualRows.length).toBeGreaterThan(0);
    expect(automaticRows.length).toBeGreaterThan(0);
    expect(automaticRows.every((r) => r.type === "SALE" || r.type === "SALE_REVERSED")).toBe(true);
    expect(manualRows.every((r) => r.type !== "SALE" && r.type !== "SALE_REVERSED")).toBe(true);
  });

  it("refuses to accept SALE as a manually-recorded movement type", async () => {
    const res = await request(app)
      .post(`/api/v1/inventory/items/${waterStockItemId}/transactions`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ type: "SALE", quantity: 1 });
    expect(res.status).toBe(400);
  });
});

/**
 * The unit model the restaurant actually uses (§ manager spec 2026-09-11):
 * prepared dishes are counted as ready-to-sell plates rather than raw
 * ingredients, drinks by cup or bottle, and chicken by the whole bird so a
 * half-chicken sale takes exactly 0.5.
 */
describe("Selling units — plate, piece, cup, whole chicken", () => {
  it("a prepared dish sold by the plate: 20 plates, sell 3 → 17, sell 5 → 12", async () => {
    const meat = await prisma.inventoryCategory.findUniqueOrThrow({ where: { name: "Meat & Poultry" } });
    const plates = await prisma.inventoryItem.create({
      data: { name: "Goat Meat Soup (plate test)", unit: "plate", categoryId: meat.id, quantityOnHand: 20 },
    });
    const menuCategory = await prisma.category.findFirstOrThrow({ where: { name: "Stock Test Drinks" } });
    const dish = await prisma.menuItem.create({
      data: { categoryId: menuCategory.id, name: "Goat Meat Soup (plate test)", price: 600 },
    });
    await prisma.menuItemIngredient.create({
      data: { menuItemId: dish.id, inventoryItemId: plates.id, quantityPerSale: 1 },
    });

    await sendOrder(dish.id, 3);
    expect(await onHand(plates.id)).toBe(17);
    await sendOrder(dish.id, 5);
    expect(await onHand(plates.id)).toBe(12);
  });

  it("shawarma sold by the piece deducts one piece per sale", async () => {
    const meat = await prisma.inventoryCategory.findUniqueOrThrow({ where: { name: "Meat & Poultry" } });
    const pieces = await prisma.inventoryItem.create({
      data: { name: "Swawarma (piece test)", unit: "piece", categoryId: meat.id, quantityOnHand: 30 },
    });
    const menuCategory = await prisma.category.findFirstOrThrow({ where: { name: "Stock Test Drinks" } });
    const dish = await prisma.menuItem.create({
      data: { categoryId: menuCategory.id, name: "Swawarma (piece test)", price: 650 },
    });
    await prisma.menuItemIngredient.create({
      data: { menuItemId: dish.id, inventoryItemId: pieces.id, quantityPerSale: 1 },
    });

    await sendOrder(dish.id, 4);
    expect(await onHand(pieces.id)).toBe(26);
  });

  it("whole chickens: full = 1, half = 0.5, and two halves equal exactly one bird", async () => {
    const meat = await prisma.inventoryCategory.findUniqueOrThrow({ where: { name: "Meat & Poultry" } });
    const birds = await prisma.inventoryItem.create({
      data: { name: "Chicken (whole-bird test)", unit: "chicken", categoryId: meat.id, quantityOnHand: 20 },
    });
    const menuCategory = await prisma.category.findFirstOrThrow({ where: { name: "Stock Test Drinks" } });
    const full = await prisma.menuItem.create({
      data: { categoryId: menuCategory.id, name: "Full Chicken (test)", price: 1800 },
    });
    const half = await prisma.menuItem.create({
      data: { categoryId: menuCategory.id, name: "Half Chicken (test)", price: 900 },
    });
    await prisma.menuItemIngredient.createMany({
      data: [
        { menuItemId: full.id, inventoryItemId: birds.id, quantityPerSale: 1 },
        { menuItemId: half.id, inventoryItemId: birds.id, quantityPerSale: 0.5 },
      ],
    });

    await sendOrder(full.id, 1);
    expect(await onHand(birds.id)).toBe(19);
    await sendOrder(half.id, 1);
    expect(await onHand(birds.id)).toBe(18.5);
    await sendOrder(half.id, 1);
    expect(await onHand(birds.id)).toBe(18); // two halves = exactly one bird, no drift

    // A half-chicken order that is cancelled returns exactly 0.5.
    const { res } = await sendOrder(half.id, 1);
    expect(await onHand(birds.id)).toBe(17.5);
    await request(app)
      .post(`/api/v1/orders/${res.body.data.order.id}/cancel-request`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ reason: "Half-chicken reversal check" });
    expect(await onHand(birds.id)).toBe(18);
  });
});

describe("Menu ↔ stock recipes", () => {
  it("exposes the recipe on the manager menu but never on the public menu", async () => {
    const managed = await request(app).get("/api/v1/menu/manage").set("Authorization", `Bearer ${managerToken}`);
    const managedWater = managed.body.data
      .flatMap((c: { items: unknown[] }) => c.items)
      .find((i: { id: string }) => i.id === waterMenuItemId);
    expect(managedWater.ingredients).toHaveLength(1);
    expect(managedWater.ingredients[0].inventoryItemId).toBe(waterStockItemId);
    expect(managedWater.ingredients[0].inventoryItemName).toBe("Water (deduction test)");
    expect(managedWater.ingredients[0].unit).toBe("bottles");

    const publicMenu = await request(app).get("/api/v1/menu");
    const publicWater = publicMenu.body.data
      .flatMap((c: { items: unknown[] }) => c.items)
      .find((i: { id: string }) => i.id === waterMenuItemId);
    expect(publicWater).toBeDefined();
    expect(publicWater.ingredients).toBeUndefined();
  });

  it("rejects a recipe referencing a stock item that doesn't exist", async () => {
    const res = await request(app)
      .patch(`/api/v1/menu/items/${unlinkedMenuItemId}/recipe`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ ingredients: [{ inventoryItemId: "00000000-0000-0000-0000-000000000000", quantityPerSale: 1 }] });
    expect(res.status).toBe(400);
  });

  it("rejects the same stock item listed twice in one recipe", async () => {
    const res = await request(app)
      .patch(`/api/v1/menu/items/${unlinkedMenuItemId}/recipe`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({
        ingredients: [
          { inventoryItemId: waterStockItemId, quantityPerSale: 1 },
          { inventoryItemId: waterStockItemId, quantityPerSale: 2 },
        ],
      });
    expect(res.status).toBe(400);
  });

  it("lets a manager set a recipe and then clear it", async () => {
    const set = await request(app)
      .patch(`/api/v1/menu/items/${unlinkedMenuItemId}/recipe`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ ingredients: [{ inventoryItemId: waterStockItemId, quantityPerSale: 2 }] });
    expect(set.status).toBe(200);
    expect(set.body.data.ingredients).toHaveLength(1);

    const cleared = await request(app)
      .patch(`/api/v1/menu/items/${unlinkedMenuItemId}/recipe`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ ingredients: [] });
    expect(cleared.status).toBe(200);
    expect(cleared.body.data.ingredients).toHaveLength(0);
    expect(await prisma.menuItemIngredient.count({ where: { menuItemId: unlinkedMenuItemId } })).toBe(0);
  });

  it("rejects a waiter setting a recipe", async () => {
    const res = await request(app)
      .patch(`/api/v1/menu/items/${unlinkedMenuItemId}/recipe`)
      .set("Authorization", `Bearer ${waiterToken}`)
      .send({ ingredients: [] });
    expect(res.status).toBe(403);
  });
});

describe("Multi-ingredient recipes", () => {
  it("deducts every ingredient of a dish, and restores them all on cancellation", async () => {
    const drinks = await prisma.inventoryCategory.findUniqueOrThrow({ where: { name: "Drinks" } });
    const mango = await prisma.inventoryItem.create({
      data: { name: "Mango (recipe test)", unit: "pieces", categoryId: drinks.id, quantityOnHand: 100 },
    });
    const sugar = await prisma.inventoryItem.create({
      data: { name: "Sugar (recipe test)", unit: "kg", categoryId: drinks.id, quantityOnHand: 10 },
    });
    const cups = await prisma.inventoryItem.create({
      data: { name: "Cups (recipe test)", unit: "pcs", categoryId: drinks.id, quantityOnHand: 500 },
    });

    const menuCategory = await prisma.category.findFirstOrThrow({ where: { name: "Stock Test Drinks" } });
    const juice = await prisma.menuItem.create({
      data: { categoryId: menuCategory.id, name: "Fresh Juice (recipe test)", price: 200 },
    });
    // One juice = 3 mangoes + 0.05 kg sugar + 1 cup.
    await request(app)
      .patch(`/api/v1/menu/items/${juice.id}/recipe`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({
        ingredients: [
          { inventoryItemId: mango.id, quantityPerSale: 3 },
          { inventoryItemId: sugar.id, quantityPerSale: 0.05 },
          { inventoryItemId: cups.id, quantityPerSale: 1 },
        ],
      });

    // Order 4 juices → 12 mangoes, 0.2 kg sugar, 4 cups.
    const { res } = await sendOrder(juice.id, 4);
    expect(res.status).toBe(201);
    expect(await onHand(mango.id)).toBe(88);
    expect(await onHand(sugar.id)).toBeCloseTo(9.8, 5);
    expect(await onHand(cups.id)).toBe(496);

    // Cancelling puts all three back exactly.
    await request(app)
      .post(`/api/v1/orders/${res.body.data.order.id}/cancel-request`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ reason: "Multi-ingredient reversal test" });
    expect(await onHand(mango.id)).toBe(100);
    expect(await onHand(sugar.id)).toBeCloseTo(10, 5);
    expect(await onHand(cups.id)).toBe(500);
  });

  it("combines two different dishes that share an ingredient into one ledger row", async () => {
    const grains = await prisma.inventoryCategory.findUniqueOrThrow({ where: { name: "Grains & Dry Foods" } });
    const rice = await prisma.inventoryItem.create({
      data: { name: "Rice (shared test)", unit: "kg", categoryId: grains.id, quantityOnHand: 50 },
    });
    const menuCategory = await prisma.category.findFirstOrThrow({ where: { name: "Stock Test Drinks" } });

    const dishA = await prisma.menuItem.create({
      data: { categoryId: menuCategory.id, name: "Rice Dish A", price: 400 },
    });
    const dishB = await prisma.menuItem.create({
      data: { categoryId: menuCategory.id, name: "Rice Dish B", price: 500 },
    });
    await prisma.menuItemIngredient.createMany({
      data: [
        { menuItemId: dishA.id, inventoryItemId: rice.id, quantityPerSale: 0.2 },
        { menuItemId: dishB.id, inventoryItemId: rice.id, quantityPerSale: 0.3 },
      ],
    });

    // One ticket with both dishes: 2×0.2 + 3×0.3 = 1.3 kg of rice.
    const tableId = await freshTable();
    const res = await request(app)
      .post("/api/v1/orders")
      .set("Authorization", `Bearer ${waiterToken}`)
      .send({
        tableId,
        items: [
          { menuItemId: dishA.id, quantity: 2 },
          { menuItemId: dishB.id, quantity: 3 },
        ],
      });
    expect(res.status).toBe(201);
    expect(await onHand(rice.id)).toBeCloseTo(48.7, 5);

    // One combined row, not two — easier to reconcile against a count.
    const riceRows = (await ledgerFor(rice.id)).filter((t) => t.type === "SALE");
    expect(riceRows).toHaveLength(1);
    expect(Number(riceRows[0]!.quantity)).toBeCloseTo(1.3, 5);
  });
});
