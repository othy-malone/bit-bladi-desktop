import { beforeAll, describe, expect, it } from "vitest";
import bcrypt from "bcryptjs";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";

/**
 * Permanently deleting a stock item (§ Delete stock item, 2026-09-19).
 *
 * Owner-only and irreversible: it destroys the item, its whole movement
 * ledger and any dormant recipe lines. What it must never touch is order
 * history — and the schema is what guarantees that, not care taken in the
 * service: OrderItem points at a MenuItem and carries its own
 * name/price snapshot, never at InventoryItem. These tests hold that line.
 */

const app = createApp();
const OWNER = { email: "invdel-owner@bitbladi.dev", pin: "3301" };
const MANAGER = { email: "invdel-manager@bitbladi.dev", pin: "3302" };
const WAITER = { email: "invdel-waiter@bitbladi.dev", pin: "3303" };
const CASHIER = { email: "invdel-cashier@bitbladi.dev", pin: "3304" };

let ownerToken: string;
let managerToken: string;
let waiterToken: string;
let cashierToken: string;
let categoryId: string;
let tableId: string;

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

async function makeStock(name: string, qty = 10) {
  return prisma.inventoryItem.create({ data: { name, unit: "piece", quantityOnHand: qty } });
}

async function makeDish(name: string, stockId: string | null, available = true) {
  const dish = await prisma.menuItem.create({
    data: { categoryId, name, price: 500, isAvailable: available },
  });
  if (stockId) {
    await prisma.menuItemIngredient.create({
      data: { menuItemId: dish.id, inventoryItemId: stockId, quantityPerSale: 1 },
    });
  }
  return dish;
}

async function deleteStock(id: string, token = ownerToken) {
  return request(app).delete(`/api/v1/inventory/items/${id}`).set(auth(token));
}

beforeAll(async () => {
  const owner = await prisma.user.create({
    data: { name: "InvDel Owner", email: OWNER.email, pinHash: await bcrypt.hash(OWNER.pin, 10), role: "OWNER" },
  });
  await prisma.user.create({
    data: { name: "InvDel Manager", email: MANAGER.email, pinHash: await bcrypt.hash(MANAGER.pin, 10), role: "MANAGER" },
  });
  await prisma.user.create({
    data: { name: "InvDel Waiter", email: WAITER.email, pinHash: await bcrypt.hash(WAITER.pin, 10), role: "WAITER" },
  });
  await prisma.user.create({
    data: { name: "InvDel Cashier", email: CASHIER.email, pinHash: await bcrypt.hash(CASHIER.pin, 10), role: "CASHIER" },
  });

  const day = await prisma.businessDay.findFirst({ where: { isClosed: false } });
  if (!day) await prisma.businessDay.create({ data: { openedById: owner.id } });
  for (const key of ["order_number", "bill_number", "receipt_number"]) {
    await prisma.counter.upsert({ where: { key }, update: {}, create: { key, value: 70000 } });
  }
  categoryId = (await prisma.category.create({ data: { name: "InvDel Cat" } })).id;
  tableId = (await prisma.restaurantTable.create({ data: { number: "ID-01", capacity: 2 } })).id;

  ownerToken = (await request(app).post("/api/v1/auth/login").send(OWNER)).body.data.accessToken;
  managerToken = (await request(app).post("/api/v1/auth/login").send(MANAGER)).body.data.accessToken;
  waiterToken = (await request(app).post("/api/v1/auth/login").send(WAITER)).body.data.accessToken;
  cashierToken = (await request(app).post("/api/v1/auth/login").send(CASHIER)).body.data.accessToken;
});

describe("Who may permanently delete a stock item", () => {
  it("lets the owner delete an unused item", async () => {
    const item = await makeStock("InvDel Unused");
    const res = await deleteStock(item.id);
    expect(res.status).toBe(204);
    expect(await prisma.inventoryItem.findUnique({ where: { id: item.id } })).toBeNull();
  });

  it("refuses a manager, a cashier and a waiter — owner only", async () => {
    const item = await makeStock("InvDel Guarded");
    for (const token of [managerToken, cashierToken, waiterToken]) {
      expect((await deleteStock(item.id, token)).status).toBe(403);
    }
    // Still there after every refusal.
    expect(await prisma.inventoryItem.findUnique({ where: { id: item.id } })).not.toBeNull();
    // ...and a manager can still do every reversible thing.
    const renamed = await request(app)
      .patch(`/api/v1/inventory/items/${item.id}`)
      .set(auth(managerToken))
      .send({ name: "InvDel Guarded Renamed" });
    expect(renamed.status).toBe(200);
  });

  it("refuses an unauthenticated request", async () => {
    const item = await makeStock("InvDel NoAuth");
    const res = await request(app).delete(`/api/v1/inventory/items/${item.id}`);
    expect(res.status).toBe(401);
    expect(await prisma.inventoryItem.findUnique({ where: { id: item.id } })).not.toBeNull();
  });
});

describe("Recipes still on the menu block deletion", () => {
  it("refuses while an available dish uses it, naming the dish", async () => {
    const item = await makeStock("InvDel InUse");
    await makeDish("InvDel Live Dish", item.id, true);

    const res = await deleteStock(item.id);
    expect(res.status).toBe(409);
    expect(res.body.error.message).toContain("InvDel Live Dish");
    expect(res.body.error.message).toMatch(/change that recipe first/i);
    expect(await prisma.inventoryItem.findUnique({ where: { id: item.id } })).not.toBeNull();
  });

  it("allows deletion once that recipe is changed", async () => {
    const item = await makeStock("InvDel Freed");
    const dish = await makeDish("InvDel Freed Dish", item.id, true);
    expect((await deleteStock(item.id)).status).toBe(409);

    // The manager empties the recipe, as the message told them to.
    const cleared = await request(app)
      .patch(`/api/v1/menu/items/${dish.id}/recipe`)
      .set(auth(ownerToken))
      .send({ ingredients: [] });
    expect(cleared.status).toBe(200);

    expect((await deleteStock(item.id)).status).toBe(204);
  });

  it("allows deletion when only a dish already off the menu uses it", async () => {
    // The reported case: a prepared dish taken off the menu, its stock item
    // then impossible to remove because the dormant recipe line counted as
    // a blocker and there was no duplicate to merge into.
    const item = await makeStock("InvDel Kuku", 19);
    const dish = await makeDish("InvDel Kuku Dish", item.id, false);

    const res = await deleteStock(item.id);
    expect(res.status).toBe(204);
    expect(await prisma.inventoryItem.findUnique({ where: { id: item.id } })).toBeNull();
    // The dormant recipe line goes with it; the dish itself survives.
    expect(await prisma.menuItemIngredient.count({ where: { menuItemId: dish.id } })).toBe(0);
    expect(await prisma.menuItem.findUnique({ where: { id: dish.id } })).not.toBeNull();
  });
});

describe("Order history survives the deletion", () => {
  it("deletes an item with real sale history, leaving the order, bill and receipt intact", async () => {
    const item = await makeStock("InvDel Sold", 50);
    const dish = await makeDish("InvDel Sold Dish", item.id, true);

    // A real sale: order → KOT → stock deduction.
    const order = await request(app)
      .post("/api/v1/orders")
      .set(auth(waiterToken))
      .send({ tableId, items: [{ menuItemId: dish.id, quantity: 3 }] });
    expect(order.status).toBe(201);
    const orderId = order.body.data.order.id;
    const orderNumber = order.body.data.order.orderNumber;

    // Stock moved, so there is genuine ledger history to destroy.
    const afterSale = await prisma.inventoryItem.findUniqueOrThrow({ where: { id: item.id } });
    expect(Number(afterSale.quantityOnHand)).toBe(47);
    expect(await prisma.inventoryTransaction.count({ where: { inventoryItemId: item.id } })).toBeGreaterThan(0);

    // Take the dish off the menu, then delete the stock item for good.
    await request(app).patch(`/api/v1/menu/items/${dish.id}`).set(auth(ownerToken)).send({ isAvailable: false });
    expect((await deleteStock(item.id)).status).toBe(204);

    // Gone, with its ledger.
    expect(await prisma.inventoryItem.findUnique({ where: { id: item.id } })).toBeNull();
    expect(await prisma.inventoryTransaction.count({ where: { inventoryItemId: item.id } })).toBe(0);

    // The order is untouched and still complete — it never pointed at stock.
    const stillThere = await prisma.order.findUniqueOrThrow({
      where: { id: orderId },
      include: { items: true },
    });
    expect(stillThere.orderNumber).toBe(orderNumber);
    expect(stillThere.items).toHaveLength(1);
    expect(stillThere.items[0]!.nameSnapshot).toBe("InvDel Sold Dish");
    expect(Number(stillThere.items[0]!.priceSnapshot)).toBe(500);
    expect(Number(stillThere.total)).toBe(1500);

    // ...and it still reads back through the API the cashier uses.
    const found = await request(app)
      .get(`/api/v1/orders/search?orderNumber=${orderNumber}`)
      .set(auth(cashierToken));
    expect(found.status).toBe(200);
    expect(found.body.data.order.items[0].name).toBe("InvDel Sold Dish");
  });

  it("keeps sales reports correct after the deletion", async () => {
    const item = await makeStock("InvDel Report", 20);
    const dish = await makeDish("InvDel Report Dish", item.id, true);
    const saleTableId = (await prisma.restaurantTable.create({ data: { number: "ID-SOLD", capacity: 2 } })).id;
    await request(app)
      .post("/api/v1/orders")
      .set(auth(waiterToken))
      .send({ tableId: saleTableId, items: [{ menuItemId: dish.id, quantity: 1 }] });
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

    const before = await request(app).get("/api/v1/reports/daily").set(auth(ownerToken));
    const beforeSales = Number(before.body.data.totalSales);

    await request(app).patch(`/api/v1/menu/items/${dish.id}`).set(auth(ownerToken)).send({ isAvailable: false });
    expect((await deleteStock(item.id)).status).toBe(204);

    // Revenue is payment-based and never touched stock, so it is unmoved...
    const after = await request(app).get("/api/v1/reports/daily").set(auth(ownerToken));
    expect(Number(after.body.data.totalSales)).toBeCloseTo(beforeSales, 2);
    // ...and the dish still appears by name in the product report, from the
    // order's own snapshot rather than from any row that was deleted.
    const products = await request(app).get("/api/v1/reports/products").set(auth(ownerToken));
    expect(products.status).toBe(200);
    expect(products.body.data.some((r: { name: string }) => r.name === "InvDel Report Dish")).toBe(true);
  });

  it("cancelling an order whose stock item was deleted is a clean no-op", async () => {
    const item = await makeStock("InvDel Cancel", 20);
    const dish = await makeDish("InvDel Cancel Dish", item.id, true);
    const order = await request(app)
      .post("/api/v1/orders")
      .set(auth(waiterToken))
      .send({ tableId, items: [{ menuItemId: dish.id, quantity: 2 }] });
    expect(order.status).toBe(201);

    await request(app).patch(`/api/v1/menu/items/${dish.id}`).set(auth(ownerToken)).send({ isAvailable: false });
    expect((await deleteStock(item.id)).status).toBe(204);

    // The restore path finds no SALE rows and returns early rather than throwing.
    const cancelled = await request(app)
      .post(`/api/v1/orders/${order.body.data.order.id}/cancel-request`)
      .set(auth(ownerToken))
      .send({ reason: "Stock item was deleted afterwards" });
    expect([200, 201]).toContain(cancelled.status);
    const after = await prisma.order.findUniqueOrThrow({ where: { id: order.body.data.order.id } });
    expect(["CANCELLED", "CANCEL_REQUESTED"]).toContain(after.status);
  });

  it("records what was destroyed in the audit log", async () => {
    const item = await makeStock("InvDel Audited", 7);
    expect((await deleteStock(item.id)).status).toBe(204);

    const entry = await prisma.auditLog.findFirstOrThrow({
      where: { action: "INVENTORY_ITEM_DELETED", entityId: item.id },
    });
    const recorded = JSON.parse(entry.oldValue ?? "{}");
    expect(recorded.name).toBe("InvDel Audited");
    expect(recorded.quantityOnHand).toBe("7");
    // The trail is all that is left, so it has to say how much history went.
    expect(recorded).toHaveProperty("ledgerRowsDestroyed");
    expect(recorded).toHaveProperty("recipeLinesRemoved");
  });
});
