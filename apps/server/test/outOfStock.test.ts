import { afterAll, beforeAll, describe, expect, it } from "vitest";
import bcrypt from "bcryptjs";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";

/**
 * OUT OF STOCK behaviour on top of the existing stock system:
 *
 *   stock > 0 → sellable · stock reaches 0 → OUT OF STOCK (still on the menu,
 *   can't be sold) · restocked → sellable again, automatically.
 *
 * The server is the authority: an order needing more than is on hand is
 * refused whole — no Order, no KOT, no stock movement — and stock can never
 * go negative. Every scenario uses its own stock item, so they're
 * independent of one another and of other test files (test.db is shared).
 */

const app = createApp();

// Distinct PIN range — test.db is shared across files and never reset.
const WAITER = { email: "oos-waiter@bitbladi.dev", pin: "2301" };
const WAITER2 = { email: "oos-waiter2@bitbladi.dev", pin: "2302" };
const MANAGER = { email: "oos-manager@bitbladi.dev", pin: "2303" };
const CASHIER = { email: "oos-cashier@bitbladi.dev", pin: "2304" };

let waiterToken: string;
let waiter2Token: string;
let managerToken: string;
let cashierToken: string;
let tableCounter = 0;
let dishCounter = 0;
const categoryIds = new Map<string, string>();

// The restaurant's real menu categories — nothing about the behaviour may depend on which one.
const CATEGORIES = ["Soups", "Grills", "Main Dishes", "Drinks", "Friday Specials", "Others"];

async function login(a: { email: string; pin: string }) {
  const res = await request(app).post("/api/v1/auth/login").send(a);
  return res.body.data.accessToken as string;
}

/** A menu dish in `category` linked to its own stock item holding `stock` units (perSale units per sale). */
async function makeDish(category: string, stock: number, name?: string, perSale = 1) {
  dishCounter += 1;
  const label = name ?? `${category} Dish ${dishCounter}`;
  const stockItem = await prisma.inventoryItem.create({
    data: { name: `OOS ${label} ${dishCounter}`, unit: "plate", quantityOnHand: stock },
  });
  const menuItem = await prisma.menuItem.create({
    data: { categoryId: categoryIds.get(category)!, name: `${label} ${dishCounter}`, price: 500 },
  });
  await prisma.menuItemIngredient.create({
    data: { menuItemId: menuItem.id, inventoryItemId: stockItem.id, quantityPerSale: perSale },
  });
  return { menuItemId: menuItem.id, stockItemId: stockItem.id, name: menuItem.name };
}

async function order(items: { menuItemId: string; quantity: number }[], token = waiterToken) {
  tableCounter += 1;
  const table = await prisma.restaurantTable.create({ data: { number: `OOS-${tableCounter}`, capacity: 4 } });
  return request(app).post("/api/v1/orders").set("Authorization", `Bearer ${token}`).send({ tableId: table.id, items });
}

async function stockOf(stockItemId: string) {
  return Number((await prisma.inventoryItem.findUniqueOrThrow({ where: { id: stockItemId } })).quantityOnHand);
}

/** What the waiter screen sees: the live sellable count, or null for an untracked dish. */
async function availableOf(menuItemId: string): Promise<{ availableQuantity: number; isOutOfStock: boolean } | null> {
  const res = await request(app).get("/api/v1/menu/availability").set("Authorization", `Bearer ${waiterToken}`);
  expect(res.status).toBe(200);
  return res.body.data.find((r: { menuItemId: string }) => r.menuItemId === menuItemId) ?? null;
}

/** The dish as it appears in its category on the public/waiter menu. */
async function menuEntry(menuItemId: string) {
  const res = await request(app).get("/api/v1/menu");
  for (const category of res.body.data as { name: string; items: { id: string; isOutOfStock: boolean; isAvailable: boolean }[] }[]) {
    const item = category.items.find((i) => i.id === menuItemId);
    if (item) return { ...item, categoryName: category.name };
  }
  return null;
}

async function restock(stockItemId: string, quantity: number) {
  return request(app)
    .post(`/api/v1/inventory/items/${stockItemId}/transactions`)
    .set("Authorization", `Bearer ${managerToken}`)
    .send({ type: "STOCK_IN", quantity, note: "Delivery" });
}

async function counts() {
  return {
    orders: await prisma.order.count(),
    kots: await prisma.kitchenOrder.count(),
    movements: await prisma.inventoryTransaction.count(),
  };
}

beforeAll(async () => {
  const hash = (pin: string) => bcrypt.hash(pin, 10);
  await prisma.user.create({ data: { name: "OOS Waiter", email: WAITER.email, pinHash: await hash(WAITER.pin), role: "WAITER" } });
  await prisma.user.create({ data: { name: "OOS Waiter Two", email: WAITER2.email, pinHash: await hash(WAITER2.pin), role: "WAITER" } });
  const manager = await prisma.user.create({
    data: { name: "OOS Manager", email: MANAGER.email, pinHash: await hash(MANAGER.pin), role: "MANAGER" },
  });
  await prisma.user.create({ data: { name: "OOS Cashier", email: CASHIER.email, pinHash: await hash(CASHIER.pin), role: "CASHIER" } });

  if (!(await prisma.businessDay.findFirst({ where: { isClosed: false } }))) {
    await prisma.businessDay.create({ data: { openedById: manager.id } });
  }
  await prisma.counter.upsert({ where: { key: "order_number" }, update: {}, create: { key: "order_number", value: 110000 } });

  for (const name of CATEGORIES) {
    const category = await prisma.category.create({ data: { name: `OOS ${name}` } });
    categoryIds.set(name, category.id);
  }

  waiterToken = await login(WAITER);
  waiter2Token = await login(WAITER2);
  managerToken = await login(MANAGER);
  cashierToken = await login(CASHIER);
}, 60_000);

afterAll(async () => {
  await prisma.$disconnect();
});

describe("Out-of-stock items", () => {
  it("1. an item with stock above zero can be ordered, and stays available", async () => {
    const soup = await makeDish("Soups", 5);
    const res = await order([{ menuItemId: soup.menuItemId, quantity: 2 }]);
    expect(res.status).toBe(201);
    expect(await stockOf(soup.stockItemId)).toBe(3);
    expect(await availableOf(soup.menuItemId)).toEqual({ menuItemId: soup.menuItemId, availableQuantity: 3, isOutOfStock: false });
    expect((await menuEntry(soup.menuItemId))!.isOutOfStock).toBe(false);
  });

  it("2–6, 10. Water stock 2: sells 1, then 1 → stock 0 → OUT OF STOCK at once, still on the menu; a third sale is refused with no order, KOT or stock movement", async () => {
    const water = await makeDish("Drinks", 2, "Water");

    expect((await order([{ menuItemId: water.menuItemId, quantity: 1 }])).status).toBe(201);
    expect(await stockOf(water.stockItemId)).toBe(1);
    expect((await availableOf(water.menuItemId))!.isOutOfStock).toBe(false);

    // Stock = 1 → can be ordered once.
    expect((await order([{ menuItemId: water.menuItemId, quantity: 1 }])).status).toBe(201);
    expect(await stockOf(water.stockItemId)).toBe(0);

    // Immediately OUT OF STOCK — but still listed in its own category, and not manager-disabled.
    expect(await availableOf(water.menuItemId)).toMatchObject({ availableQuantity: 0, isOutOfStock: true });
    const entry = await menuEntry(water.menuItemId);
    expect(entry).toMatchObject({ isOutOfStock: true, isAvailable: true, categoryName: "OOS Drinks" });

    // A third sale — through the API directly — is refused and leaves nothing behind.
    const before = await counts();
    const third = await order([{ menuItemId: water.menuItemId, quantity: 1 }]);
    expect(third.status).toBe(409);
    expect(third.body.error.code).toBe("OUT_OF_STOCK");
    expect(third.body.error.message).toBe(`Cannot send order. ${water.name} is out of stock. Please remove it from the order.`);
    expect(await counts()).toEqual(before); // no Order, no KOT, no deduction
    expect(await stockOf(water.stockItemId)).toBe(0);
  });

  it("5, 7. an out-of-stock item sinks the whole order — no partial sale — and stock never goes negative", async () => {
    const soldOut = await makeDish("Grills", 0);
    const fine = await makeDish("Main Dishes", 10);

    const before = await counts();
    const mixed = await order([
      { menuItemId: fine.menuItemId, quantity: 1 },
      { menuItemId: soldOut.menuItemId, quantity: 1 },
    ]);
    expect(mixed.status).toBe(409);
    expect(mixed.body.error.message).toContain(`${soldOut.name} is out of stock`);
    expect(await counts()).toEqual(before);
    expect(await stockOf(fine.stockItemId)).toBe(10); // the valid item wasn't sold either

    // Asking for more than is left names the real figure and moves nothing.
    const three = await makeDish("Main Dishes", 3);
    const tooMany = await order([{ menuItemId: three.menuItemId, quantity: 5 }]);
    expect(tooMany.status).toBe(409);
    expect(tooMany.body.error.message).toContain(`Only 3 ${three.name} left — the order has 5`);
    expect(await stockOf(three.stockItemId)).toBe(3);

    // The same dish on two cart lines is counted together, not line by line.
    const split = await order([
      { menuItemId: three.menuItemId, quantity: 2 },
      { menuItemId: three.menuItemId, quantity: 2 },
    ]);
    expect(split.status).toBe(409);
    expect(await stockOf(three.stockItemId)).toBe(3);

    for (const id of [soldOut.stockItemId, fine.stockItemId, three.stockItemId]) {
      expect(await stockOf(id)).toBeGreaterThanOrEqual(0);
    }
  });

  it("4. two waiters sending the last unit at the same moment: exactly one order goes through", async () => {
    const last = await makeDish("Friday Specials", 1);
    const results = await Promise.all([
      order([{ menuItemId: last.menuItemId, quantity: 1 }], waiterToken),
      order([{ menuItemId: last.menuItemId, quantity: 1 }], waiter2Token),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await stockOf(last.stockItemId)).toBe(0);
    expect(await prisma.inventoryTransaction.count({ where: { inventoryItemId: last.stockItemId, type: "SALE" } })).toBe(1);
  });

  it("8. recording new stock makes the item available again, automatically", async () => {
    const water = await makeDish("Drinks", 0, "Water");
    expect((await availableOf(water.menuItemId))!.isOutOfStock).toBe(true);

    const restocked = await restock(water.stockItemId, 50);
    expect(restocked.status).toBe(201);
    expect(restocked.body.data.item).toMatchObject({ quantityOnHand: "50", isOutOfStock: false });

    expect(await availableOf(water.menuItemId)).toMatchObject({ availableQuantity: 50, isOutOfStock: false });
    expect((await menuEntry(water.menuItemId))!.isOutOfStock).toBe(false);
    expect((await order([{ menuItemId: water.menuItemId, quantity: 1 }])).status).toBe(201);
    expect(await stockOf(water.stockItemId)).toBe(49);
  });

  it("9. the full cycle works the same in every menu category", async () => {
    for (const category of CATEGORIES) {
      const dish = await makeDish(category, 1);
      expect((await order([{ menuItemId: dish.menuItemId, quantity: 1 }])).status).toBe(201);
      expect(await stockOf(dish.stockItemId)).toBe(0);
      expect((await menuEntry(dish.menuItemId))!.isOutOfStock).toBe(true);
      expect((await order([{ menuItemId: dish.menuItemId, quantity: 1 }])).status).toBe(409);
      await restock(dish.stockItemId, 5);
      expect((await menuEntry(dish.menuItemId))!.isOutOfStock).toBe(false);
      expect((await order([{ menuItemId: dish.menuItemId, quantity: 1 }])).status).toBe(201);
    }
  });

  it("a dish with no stock link is never out of stock", async () => {
    const plain = await prisma.menuItem.create({
      data: { categoryId: categoryIds.get("Others")!, name: "Untracked Tea", price: 100 },
    });
    expect(await availableOf(plain.id)).toBeNull();
    expect((await menuEntry(plain.id))!.isOutOfStock).toBe(false);
    expect((await order([{ menuItemId: plain.id, quantity: 7 }])).status).toBe(201);
  });

  it("11. existing deduction keeps working: fractional and multi-ingredient recipes, and cancellation restores availability", async () => {
    // Half chicken = 0.5 bird. One bird on hand → two halves sellable.
    const half = await makeDish("Grills", 1, "Half Chicken", 0.5);
    expect((await availableOf(half.menuItemId))!.availableQuantity).toBe(2);
    expect((await order([{ menuItemId: half.menuItemId, quantity: 2 }])).status).toBe(201);
    expect(await stockOf(half.stockItemId)).toBe(0);
    expect((await availableOf(half.menuItemId))!.isOutOfStock).toBe(true);

    // Juice = 3 mangoes + 1 cup: the scarcest ingredient decides.
    const mango = await prisma.inventoryItem.create({ data: { name: "OOS Mango", unit: "pieces", quantityOnHand: 5 } });
    const cups = await prisma.inventoryItem.create({ data: { name: "OOS Cups", unit: "pcs", quantityOnHand: 10 } });
    const juice = await prisma.menuItem.create({ data: { categoryId: categoryIds.get("Drinks")!, name: "OOS Juice", price: 200 } });
    await prisma.menuItemIngredient.createMany({
      data: [
        { menuItemId: juice.id, inventoryItemId: mango.id, quantityPerSale: 3 },
        { menuItemId: juice.id, inventoryItemId: cups.id, quantityPerSale: 1 },
      ],
    });
    expect((await availableOf(juice.id))!.availableQuantity).toBe(1); // floor(5 / 3)
    expect((await order([{ menuItemId: juice.id, quantity: 2 }])).status).toBe(409);
    const sold = await order([{ menuItemId: juice.id, quantity: 1 }]);
    expect(sold.status).toBe(201);
    expect(await stockOf(mango.id)).toBe(2);
    expect(await stockOf(cups.id)).toBe(9);
    expect((await availableOf(juice.id))!.isOutOfStock).toBe(true);

    // Cancelling the order puts the stock back — and the juice is sellable again.
    const cancel = await request(app)
      .post(`/api/v1/orders/${sold.body.data.order.id}/cancel-request`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ reason: "Customer left" });
    expect(cancel.status).toBe(201);
    expect(await stockOf(mango.id)).toBe(5);
    expect(await stockOf(cups.id)).toBe(10);
    expect((await availableOf(juice.id))!.isOutOfStock).toBe(false);
  });

  it("12. the Stock screen keeps showing the real quantity with the OUT OF STOCK flag; manual movements are unchanged", async () => {
    const water = await makeDish("Drinks", 1, "Water");
    await order([{ menuItemId: water.menuItemId, quantity: 1 }]);

    const list = await request(app).get("/api/v1/inventory/items").set("Authorization", `Bearer ${managerToken}`);
    const row = list.body.data.find((i: { id: string }) => i.id === water.stockItemId);
    expect(row).toMatchObject({ quantityOnHand: "0", isOutOfStock: true, isActive: true });

    // A person still can't take it below zero by hand.
    const manual = await request(app)
      .post(`/api/v1/inventory/items/${water.stockItemId}/transactions`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ type: "STOCK_OUT", quantity: 1 });
    expect(manual.status).toBe(400);

    // The manager's menu shows the automatic state without disabling the dish.
    const managed = await request(app).get("/api/v1/menu/manage").set("Authorization", `Bearer ${managerToken}`);
    const dish = managed.body.data.flatMap((c: { items: unknown[] }) => c.items).find((i: { id: string }) => i.id === water.menuItemId);
    expect(dish).toMatchObject({ isOutOfStock: true, isAvailable: true, availableQuantity: 0 });
  });

  it("13. permissions are unchanged", async () => {
    const dish = await makeDish("Others", 5);

    // A cashier still can't take orders; a waiter still can't touch stock.
    expect((await order([{ menuItemId: dish.menuItemId, quantity: 1 }], cashierToken)).status).toBe(403);
    expect(
      (
        await request(app)
          .post(`/api/v1/inventory/items/${dish.stockItemId}/transactions`)
          .set("Authorization", `Bearer ${waiterToken}`)
          .send({ type: "STOCK_IN", quantity: 10 })
      ).status
    ).toBe(403);
    expect((await request(app).get("/api/v1/inventory/items").set("Authorization", `Bearer ${waiterToken}`)).status).toBe(403);
    expect((await request(app).get("/api/v1/menu/manage").set("Authorization", `Bearer ${waiterToken}`)).status).toBe(403);

    // Exact counts need a signed-in user; the public menu only carries the OUT OF STOCK flag.
    expect((await request(app).get("/api/v1/menu/availability")).status).toBe(401);
    const publicMenu = await request(app).get("/api/v1/menu");
    const publicDish = publicMenu.body.data.flatMap((c: { items: unknown[] }) => c.items).find((i: { id: string }) => i.id === dish.menuItemId);
    expect(publicDish.isOutOfStock).toBe(false);
    expect(publicDish.availableQuantity).toBeUndefined();
    expect(publicDish.ingredients).toBeUndefined();
  });
});
