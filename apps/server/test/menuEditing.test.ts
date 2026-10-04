import { beforeAll, describe, expect, it } from "vitest";
import bcrypt from "bcryptjs";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";

/**
 * Renaming and deleting menu items (2026-09-18).
 *
 * Reported from the live install as "some items can't be deleted or
 * renamed". Three separate causes, all covered here:
 *
 *  1. Renaming a dish to a name already used in its category hit the
 *     database's @@unique([categoryId, name]) and came back as a bare
 *     P2002 — shown to the manager as "Something went wrong" with a
 *     reference number and no way to tell what was wrong.
 *  2. "Chicken" and "chicken" were two different dishes to that exact
 *     constraint, so near-duplicates could be created freely and then read
 *     identically on the menu.
 *  3. Deletion is refused once a dish has order history — correct and
 *     deliberate (receipts and reports point at the row) — but combined
 *     with there being no rename control on the screen at all, a
 *     misspelled dish that had been ordered once could never be corrected.
 */

const app = createApp();
const OWNER = { email: "menuedit-owner@bitbladi.dev", pin: "3201" };
const WAITER = { email: "menuedit-waiter@bitbladi.dev", pin: "3202" };
const MANAGER = { email: "menuedit-manager@bitbladi.dev", pin: "3203" };

let ownerToken: string;
let waiterToken: string;
let managerToken: string;
let categoryId: string;
let otherCategoryId: string;
let tableId: string;

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

async function addItem(catId: string, name: string, price = 100) {
  return request(app)
    .post("/api/v1/menu/items")
    .set(auth(ownerToken))
    .send({ categoryId: catId, name, price });
}

async function patchItem(id: string, input: Record<string, unknown>) {
  return request(app).patch(`/api/v1/menu/items/${id}`).set(auth(ownerToken)).send(input);
}

async function removeItem(id: string) {
  return request(app).delete(`/api/v1/menu/items/${id}`).set(auth(ownerToken));
}

beforeAll(async () => {
  const owner = await prisma.user.create({
    data: { name: "Menu Owner", email: OWNER.email, pinHash: await bcrypt.hash(OWNER.pin, 10), role: "OWNER" },
  });
  await prisma.user.create({
    data: { name: "Menu Waiter", email: WAITER.email, pinHash: await bcrypt.hash(WAITER.pin, 10), role: "WAITER" },
  });
  await prisma.user.create({
    data: { name: "Menu Manager", email: MANAGER.email, pinHash: await bcrypt.hash(MANAGER.pin, 10), role: "MANAGER" },
  });
  const day = await prisma.businessDay.findFirst({ where: { isClosed: false } });
  if (!day) await prisma.businessDay.create({ data: { openedById: owner.id } });
  for (const key of ["order_number", "bill_number", "receipt_number"]) {
    await prisma.counter.upsert({ where: { key }, update: {}, create: { key, value: 60000 } });
  }
  categoryId = (await prisma.category.create({ data: { name: "Menu Edit Cat" } })).id;
  otherCategoryId = (await prisma.category.create({ data: { name: "Menu Edit Cat 2" } })).id;
  tableId = (await prisma.restaurantTable.create({ data: { number: "ME-01", capacity: 2 } })).id;

  ownerToken = (await request(app).post("/api/v1/auth/login").send(OWNER)).body.data.accessToken;
  waiterToken = (await request(app).post("/api/v1/auth/login").send(WAITER)).body.data.accessToken;
  managerToken = (await request(app).post("/api/v1/auth/login").send(MANAGER)).body.data.accessToken;
});

describe("Renaming a menu item", () => {
  it("deletes a dish that has already been sold, keeping the order intact", async () => {
    const item = await addItem(categoryId, "Sold Then Deleted", 250);
    const saleTableId = (await prisma.restaurantTable.create({ data: { number: "ME-SOLD", capacity: 2 } })).id;
    const order = await request(app)
      .post("/api/v1/orders")
      .set(auth(waiterToken))
      .send({ tableId: saleTableId, items: [{ menuItemId: item.body.data.id, quantity: 2 }] });
    expect(order.status).toBe(201);
    const orderId = order.body.data.order.id;
    const orderNumber = order.body.data.order.orderNumber;
    // Billed and paid, so it is a sale: reports count paid orders, by the
    // date paid. Its own table, so the shared one stays as later tests expect.
    await prisma.paymentMethod.upsert({ where: { code: "CASH" }, update: {}, create: { code: "CASH", label: "Cash" } });
    const bill = (await request(app).post("/api/v1/bills").set(auth(managerToken)).send({ tableId: saleTableId })).body.data.bill;
    await request(app).post(`/api/v1/tables/${saleTableId}/bill/print`).set(auth(waiterToken));
    const paid = await request(app)
      .post("/api/v1/payments")
      .set(auth(managerToken))
      .send({ billId: bill.id, amount: Number(bill.total), methodCode: "CASH" });
    expect(paid.status).toBe(201);

    await patchItem(item.body.data.id, { isAvailable: false });
    const gone = await removeItem(item.body.data.id);
    expect(gone.status).toBe(204);
    expect(await prisma.menuItem.findUnique({ where: { id: item.body.data.id } })).toBeNull();

    // The order line survives with its own name and price — the link is
    // simply cleared, which is the whole point of the snapshot columns.
    const line = await prisma.orderItem.findFirstOrThrow({ where: { orderId } });
    expect(line.menuItemId).toBeNull();
    expect(line.nameSnapshot).toBe("Sold Then Deleted");
    expect(Number(line.priceSnapshot)).toBe(250);
    expect(line.quantity).toBe(2);

    // The order still totals the same and still reads back for the cashier.
    const stillThere = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(Number(stillThere.total)).toBe(500);
    const found = await request(app)
      .get(`/api/v1/orders/search?orderNumber=${orderNumber}`)
      .set(auth(ownerToken));
    expect(found.status).toBe(200);
    expect(found.body.data.order.items[0].name).toBe("Sold Then Deleted");
    expect(found.body.data.order.items[0].menuItemId).toBeNull();

    // ...and it still appears by name in the product report.
    const products = await request(app).get("/api/v1/reports/products").set(auth(ownerToken));
    expect(products.body.data.some((r: { name: string }) => r.name === "Sold Then Deleted")).toBe(true);
  });

  it("lets only the owner delete a dish that has been sold", async () => {
    const item = await addItem(categoryId, "Manager Cannot Delete This", 100);
    await request(app)
      .post("/api/v1/orders")
      .set(auth(waiterToken))
      .send({ tableId, items: [{ menuItemId: item.body.data.id, quantity: 1 }] });
    await patchItem(item.body.data.id, { isAvailable: false });

    const asManager = await request(app)
      .delete(`/api/v1/menu/items/${item.body.data.id}`)
      .set(auth(managerToken));
    expect(asManager.status).toBe(403);
    expect(asManager.body.error.message).toMatch(/only the owner/i);
    expect(await prisma.menuItem.findUnique({ where: { id: item.body.data.id } })).not.toBeNull();

    expect((await removeItem(item.body.data.id)).status).toBe(204);
  });

  it("still lets a manager delete a dish nobody ever ordered", async () => {
    const item = await addItem(categoryId, "Never Ordered Typo", 100);
    await patchItem(item.body.data.id, { isAvailable: false });
    const res = await request(app)
      .delete(`/api/v1/menu/items/${item.body.data.id}`)
      .set(auth(managerToken));
    expect(res.status).toBe(204);
  });

  it("renames a dish that has already been ordered", async () => {
    const item = await addItem(categoryId, "Chikn Curry");
    // Order it, so it has the history that (correctly) blocks deletion.
    const order = await request(app)
      .post("/api/v1/orders")
      .set(auth(waiterToken))
      .send({ tableId, items: [{ menuItemId: item.body.data.id, quantity: 1 }] });
    expect(order.status).toBe(201);

    // Renaming is the non-destructive fix and always available.
    await patchItem(item.body.data.id, { isAvailable: false });
    const renamed = await patchItem(item.body.data.id, { name: "Chicken Curry" });
    expect(renamed.status).toBe(200);
    expect(renamed.body.data.name).toBe("Chicken Curry");

    // The order it was already on keeps its own snapshot of the old name,
    // so past receipts and reports do not silently rewrite themselves.
    const orderItem = await prisma.orderItem.findFirstOrThrow({
      where: { menuItemId: item.body.data.id },
    });
    expect(orderItem.nameSnapshot).toBe("Chikn Curry");
  });

  it("refuses a rename that collides, naming the dish already there", async () => {
    await addItem(categoryId, "Sambusa");
    const other = await addItem(categoryId, "Samosa");

    const res = await patchItem(other.body.data.id, { name: "Sambusa" });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("CONFLICT");
    expect(res.body.error.message).toContain("Sambusa");
    // Never the old opaque failure.
    expect(res.body.error.message).not.toMatch(/something went wrong/i);
  });

  it("treats a name differing only by case or spacing as the same dish", async () => {
    await addItem(categoryId, "Kisra");
    for (const variant of ["kisra", "KISRA", "  Kisra  "]) {
      const res = await addItem(categoryId, variant);
      expect(res.status).toBe(409);
      expect(res.body.error.message).toContain("Kisra");
    }
  });

  it("allows the same name in a different category", async () => {
    expect((await addItem(categoryId, "Water")).status).toBe(201);
    expect((await addItem(otherCategoryId, "Water")).status).toBe(201);
  });

  it("refuses a move into a category where that name is taken", async () => {
    await addItem(otherCategoryId, "Fresh Juice");
    const moving = await addItem(categoryId, "Fresh Juice");

    const res = await patchItem(moving.body.data.id, { categoryId: otherCategoryId });
    expect(res.status).toBe(409);
    expect(res.body.error.message).toContain("Fresh Juice");
  });

  it("saving a dish without changing its name is not a collision with itself", async () => {
    const item = await addItem(categoryId, "Ful Medames");
    const res = await patchItem(item.body.data.id, { name: "Ful Medames", price: 450 });
    expect(res.status).toBe(200);
    expect(res.body.data.price).toBe("450");
  });
});

describe("Deleting a menu item", () => {
  it("refuses while the dish is still available, then allows it once disabled", async () => {
    const item = await addItem(categoryId, "Mistake Dish");

    const tooSoon = await removeItem(item.body.data.id);
    expect(tooSoon.status).toBe(409);
    expect(tooSoon.body.error.message).toMatch(/disable/i);

    await patchItem(item.body.data.id, { isAvailable: false });
    const gone = await removeItem(item.body.data.id);
    expect(gone.status).toBe(204);
    expect(await prisma.menuItem.findUnique({ where: { id: item.body.data.id } })).toBeNull();
  });

  it("deletes a dish that had a recipe, taking the recipe lines with it", async () => {
    const item = await addItem(categoryId, "Recipe Dish");
    const stock = await prisma.inventoryItem.create({
      data: { name: "Menu Edit Stock", unit: "piece", quantityOnHand: 10 },
    });
    await prisma.menuItemIngredient.create({
      data: { menuItemId: item.body.data.id, inventoryItemId: stock.id, quantityPerSale: 1 },
    });

    await patchItem(item.body.data.id, { isAvailable: false });
    const res = await removeItem(item.body.data.id);
    expect(res.status).toBe(204);
    // The recipe line goes with it; the stock item itself is untouched.
    expect(await prisma.menuItemIngredient.count({ where: { menuItemId: item.body.data.id } })).toBe(0);
    expect(await prisma.inventoryItem.findUnique({ where: { id: stock.id } })).not.toBeNull();
  });

  it("frees the name once the dish is gone, so it can be typed again", async () => {
    const item = await addItem(categoryId, "Temporary Special");
    await patchItem(item.body.data.id, { isAvailable: false });
    expect((await removeItem(item.body.data.id)).status).toBe(204);
    expect((await addItem(categoryId, "Temporary Special")).status).toBe(201);
  });
});

describe("Menu categories", () => {
  it("refuses a duplicate category name, case-insensitively, naming the one already there", async () => {
    const first = await request(app)
      .post("/api/v1/menu/categories")
      .set(auth(ownerToken))
      .send({ name: "Grills Section" });
    expect(first.status).toBe(201);

    const res = await request(app)
      .post("/api/v1/menu/categories")
      .set(auth(ownerToken))
      .send({ name: "grills section" });
    expect(res.status).toBe(409);
    expect(res.body.error.message).toContain("Grills Section");
    expect(res.body.error.message).not.toMatch(/something went wrong/i);
  });
});
