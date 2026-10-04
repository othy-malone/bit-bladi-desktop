import { afterAll, beforeAll, describe, expect, it } from "vitest";
import bcrypt from "bcryptjs";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";

const app = createApp();

const WAITER = { email: "mgr-waiter@bitbladi.dev", pin: "1401" };
const MANAGER = { email: "mgr-manager@bitbladi.dev", pin: "1402" };
const OWNER = { email: "mgr-owner@bitbladi.dev", pin: "1403" };

let waiterToken: string;
let managerToken: string;
let ownerToken: string;
let categoryId: string;
let menuItemId: string;

async function createTable(number: string) {
  const table = await prisma.restaurantTable.create({ data: { number, capacity: 4 } });
  return table.id;
}

async function sendOrder(tableId: string, quantity = 1) {
  const res = await request(app)
    .post("/api/v1/orders")
    .set("Authorization", `Bearer ${waiterToken}`)
    .send({ tableId, items: [{ menuItemId, quantity }] });
  return res.body.data.order;
}

beforeAll(async () => {
  const waiterPinHash = await bcrypt.hash(WAITER.pin, 10);
  const managerPinHash = await bcrypt.hash(MANAGER.pin, 10);
  const ownerPinHash = await bcrypt.hash(OWNER.pin, 10);
  await prisma.user.create({ data: { name: "Mgr Waiter", email: WAITER.email, pinHash: waiterPinHash, role: "WAITER" } });
  await prisma.user.create({ data: { name: "Mgr Manager", email: MANAGER.email, pinHash: managerPinHash, role: "MANAGER" } });
  const owner = await prisma.user.create({
    data: { name: "Mgr Owner", email: OWNER.email, pinHash: ownerPinHash, role: "OWNER" },
  });

  // Deterministic business-day state regardless of what other test files left open.
  await prisma.businessDay.updateMany({ where: { isClosed: false }, data: { isClosed: true, closedAt: new Date() } });
  await prisma.businessDay.create({ data: { openedById: owner.id } });

  const category = await prisma.category.create({ data: { name: "Manager Test Category" } });
  categoryId = category.id;
  const item = await prisma.menuItem.create({
    data: { categoryId, name: "Manager Test Dish", price: 500 },
  });
  menuItemId = item.id;

  await prisma.counter.upsert({
    where: { key: "order_number" },
    update: {},
    create: { key: "order_number", value: 40000 },
  });
  await prisma.counter.upsert({
    where: { key: "receipt_number" },
    update: {},
    create: { key: "receipt_number", value: 60000 },
  });
  await prisma.counter.upsert({
    where: { key: "bill_number" },
    update: {},
    create: { key: "bill_number", value: 0 },
  });
  for (const [code, label] of [
    ["CASH", "Cash"],
    ["MPESA", "M-Pesa"],
    ["CARD", "Card"],
  ] as const) {
    await prisma.paymentMethod.upsert({ where: { code }, update: {}, create: { code, label } });
  }

  waiterToken = (await request(app).post("/api/v1/auth/login").send(WAITER)).body.data.accessToken;
  managerToken = (await request(app).post("/api/v1/auth/login").send(MANAGER)).body.data.accessToken;
  ownerToken = (await request(app).post("/api/v1/auth/login").send(OWNER)).body.data.accessToken;
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("Menu management", () => {
  it("rejects a waiter creating a category", async () => {
    const res = await request(app)
      .post("/api/v1/menu/categories")
      .set("Authorization", `Bearer ${waiterToken}`)
      .send({ name: "Should Fail" });
    expect(res.status).toBe(403);
  });

  it("lets a manager create a category and menu item, then update price and disable it", async () => {
    const cat = await request(app)
      .post("/api/v1/menu/categories")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ name: "Grilled Specials" });
    expect(cat.status).toBe(201);

    const item = await request(app)
      .post("/api/v1/menu/items")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ categoryId: cat.body.data.id, name: "Suya Skewer", price: 350 });
    expect(item.status).toBe(201);
    expect(item.body.data.price).toBe("350");

    const priceChange = await request(app)
      .patch(`/api/v1/menu/items/${item.body.data.id}`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ price: 400 });
    expect(priceChange.status).toBe(200);
    expect(priceChange.body.data.price).toBe("400");

    const disable = await request(app)
      .patch(`/api/v1/menu/items/${item.body.data.id}`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ isAvailable: false });
    expect(disable.status).toBe(200);
    expect(disable.body.data.isAvailable).toBe(false);

    const managementView = await request(app)
      .get("/api/v1/menu/manage")
      .set("Authorization", `Bearer ${managerToken}`);
    const found = managementView.body.data
      .flatMap((c: { items: { id: string }[] }) => c.items)
      .find((i: { id: string }) => i.id === item.body.data.id);
    expect(found.isAvailable).toBe(false);
  });

  it("rejects a waiter deleting an item, and rejects deleting one that's still available", async () => {
    const cat = await request(app)
      .post("/api/v1/menu/categories")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ name: "Delete Test Category A" });
    const item = await request(app)
      .post("/api/v1/menu/items")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ categoryId: cat.body.data.id, name: "Never Ordered Dish", price: 200 });

    const waiterAttempt = await request(app)
      .delete(`/api/v1/menu/items/${item.body.data.id}`)
      .set("Authorization", `Bearer ${waiterToken}`);
    expect(waiterAttempt.status).toBe(403);

    const stillAvailable = await request(app)
      .delete(`/api/v1/menu/items/${item.body.data.id}`)
      .set("Authorization", `Bearer ${managerToken}`);
    expect(stillAvailable.status).toBe(409);
  });

  it("lets only the owner delete a disabled item that has real order history", async () => {
    const cat = await request(app)
      .post("/api/v1/menu/categories")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ name: "Delete Test Category B" });
    const item = await request(app)
      .post("/api/v1/menu/items")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ categoryId: cat.body.data.id, name: "Discontinued Dish", price: 300 });
    const itemId = item.body.data.id;

    const tableId = await createTable("MENU-DELETE-HISTORY-01");
    await request(app)
      .post("/api/v1/orders")
      .set("Authorization", `Bearer ${waiterToken}`)
      .send({ tableId, items: [{ menuItemId: itemId, quantity: 1 }] });

    await request(app)
      .patch(`/api/v1/menu/items/${itemId}`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ isAvailable: false });

    // A dish that has been SOLD is part of the restaurant's trading history,
    // so removing it for good is the owner's call (§ deleting a dish that
    // has been ordered, 2026-09-19 — this used to be refused outright, which
    // left a dish mistyped once and sold once uncorrectable forever).
    const asManager = await request(app)
      .delete(`/api/v1/menu/items/${itemId}`)
      .set("Authorization", `Bearer ${managerToken}`);
    expect(asManager.status).toBe(403);
    expect(asManager.body.error.message).toMatch(/only the owner/i);

    // Confirmed still there — the rejected attempt must not have removed it.
    const managementView = await request(app)
      .get("/api/v1/menu/manage")
      .set("Authorization", `Bearer ${managerToken}`);
    const stillExists = managementView.body.data
      .flatMap((c: { items: { id: string }[] }) => c.items)
      .some((i: { id: string }) => i.id === itemId);
    expect(stillExists).toBe(true);

    // The owner can, and the order it was sold on survives intact: the line
    // keeps its own name and price and simply loses the link.
    const asOwner = await request(app)
      .delete(`/api/v1/menu/items/${itemId}`)
      .set("Authorization", `Bearer ${ownerToken}`);
    expect(asOwner.status).toBe(204);

    const line = await prisma.orderItem.findFirstOrThrow({ where: { nameSnapshot: "Discontinued Dish" } });
    expect(line.menuItemId).toBeNull();
    expect(Number(line.priceSnapshot)).toBe(300);
  });

  it("lets a manager delete a disabled item that was never ordered", async () => {
    const cat = await request(app)
      .post("/api/v1/menu/categories")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ name: "Delete Test Category C" });
    const item = await request(app)
      .post("/api/v1/menu/items")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ categoryId: cat.body.data.id, name: "Duplicate Entry Mistake", price: 100 });
    const itemId = item.body.data.id;

    await request(app)
      .patch(`/api/v1/menu/items/${itemId}`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ isAvailable: false });

    const deleteRes = await request(app)
      .delete(`/api/v1/menu/items/${itemId}`)
      .set("Authorization", `Bearer ${managerToken}`);
    expect(deleteRes.status).toBe(204);

    const managementView = await request(app)
      .get("/api/v1/menu/manage")
      .set("Authorization", `Bearer ${managerToken}`);
    const stillExists = managementView.body.data
      .flatMap((c: { items: { id: string }[] }) => c.items)
      .some((i: { id: string }) => i.id === itemId);
    expect(stillExists).toBe(false);
  });
});

describe("User management", () => {
  // Email is no longer part of user creation (staff sign in with a PIN, and
  // a manager never enters or sees one — see userService.createUser, which
  // now always generates its own placeholder) — capture the created id
  // directly instead of a since-removed "find by the email I sent" lookup.
  let newWaiterId: string;

  it("lets a manager create a waiter but not an owner", async () => {
    const okRes = await request(app)
      .post("/api/v1/users")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ name: "New Waiter", pin: "1404", role: "WAITER" });
    expect(okRes.status).toBe(201);
    newWaiterId = okRes.body.data.id;

    const forbidden = await request(app)
      .post("/api/v1/users")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ name: "New Owner", pin: "1405", role: "OWNER" });
    expect(forbidden.status).toBe(403);
  });

  it("lets an owner create another owner", async () => {
    const res = await request(app)
      .post("/api/v1/users")
      .set("Authorization", `Bearer ${ownerToken}`)
      // Owners and managers need a 6-digit PIN (packages/validation/src/pin.ts).
      .send({ name: "Second Owner", pin: "140629", role: "OWNER" });
    expect(res.status).toBe(201);
  });

  it("rejects a PIN already used by another active staff member", async () => {
    const res = await request(app)
      .post("/api/v1/users")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ name: "PIN Clash", pin: WAITER.pin, role: "WAITER" });
    expect(res.status).toBe(409);
  });

  it("blocks a manager from editing an owner account", async () => {
    const res = await request(app)
      .patch(`/api/v1/users/${(await prisma.user.findUniqueOrThrow({ where: { email: OWNER.email } })).id}`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ name: "Renamed" });
    expect(res.status).toBe(403);
  });

  it("lets a manager disable a waiter account", async () => {
    const res = await request(app)
      .patch(`/api/v1/users/${newWaiterId}`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ isActive: false });
    expect(res.status).toBe(200);
    expect(res.body.data.isActive).toBe(false);
  });

  it("kills an already-issued refresh token the moment a manager deactivates that user, not just future logins", async () => {
    const pinHash = await bcrypt.hash("1499", 10);
    await prisma.user.create({
      data: { name: "Soon Deactivated", email: "soon-deactivated@bitbladi.dev", pinHash, role: "WAITER" },
    });
    const login = await request(app).post("/api/v1/auth/login").send({ pin: "1499" });
    expect(login.status).toBe(200);

    const user = await prisma.user.findUniqueOrThrow({ where: { email: "soon-deactivated@bitbladi.dev" } });
    const deactivate = await request(app)
      .patch(`/api/v1/users/${user.id}`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ isActive: false });
    expect(deactivate.status).toBe(200);

    // The refresh token issued at login is still unexpired and unrevoked
    // by any explicit logout — it must be rejected now that the user is
    // inactive, not keep minting fresh access tokens.
    const refreshRes = await request(app)
      .post("/api/v1/auth/refresh")
      .send({ refreshToken: login.body.data.refreshToken });
    expect(refreshRes.status).toBe(401);
  });
});

describe("Cancellation workflow (manager-side only, 2026-09-03)", () => {
  it("rejects a waiter viewing the pending queue", async () => {
    const res = await request(app)
      .get("/api/v1/cancellation-requests")
      .set("Authorization", `Bearer ${waiterToken}`);
    expect(res.status).toBe(403);
  });

  it("rejects a waiter cancelling an order directly", async () => {
    const tableId = await createTable("MGR-CANCEL-00");
    const order = await sendOrder(tableId);

    const res = await request(app)
      .post(`/api/v1/orders/${order.id}/cancel-request`)
      .set("Authorization", `Bearer ${waiterToken}`)
      .send({ reason: "Should be forbidden" });
    expect(res.status).toBe(403);

    const orderAfter = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(orderAfter.status).toBe("SUBMITTED");
  });

  it("lets a manager cancel an order in a single call, auto-approved", async () => {
    const tableId = await createTable("MGR-CANCEL-01");
    const order = await sendOrder(tableId);

    const cancelRes = await request(app)
      .post(`/api/v1/orders/${order.id}/cancel-request`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ reason: "Customer changed order" });
    expect(cancelRes.status).toBe(201);
    expect(cancelRes.body.data.status).toBe("APPROVED");

    const orderAfter = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(orderAfter.status).toBe("CANCELLED");

    const history = await request(app)
      .get("/api/v1/cancellation-requests/all")
      .set("Authorization", `Bearer ${managerToken}`);
    expect(history.body.data.some((r: { id: string }) => r.id === cancelRes.body.data.id)).toBe(true);
  });

  it("two managers cancelling the same order at the same instant — only one cancellation is recorded (§ Phase 5 gap-rectification, 2026-09-07)", async () => {
    const tableId = await createTable("MGR-CANCEL-RACE");
    const order = await sendOrder(tableId);

    const [first, second] = await Promise.all([
      request(app)
        .post(`/api/v1/orders/${order.id}/cancel-request`)
        .set("Authorization", `Bearer ${managerToken}`)
        .send({ reason: "Manager A" }),
      request(app)
        .post(`/api/v1/orders/${order.id}/cancel-request`)
        .set("Authorization", `Bearer ${ownerToken}`)
        .send({ reason: "Owner B" }),
    ]);

    const statuses = [first.status, second.status].sort();
    expect(statuses).toEqual([201, 409]);

    const orderAfter = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(orderAfter.status).toBe("CANCELLED");

    const requestsForOrder = await prisma.cancellationRequest.findMany({ where: { orderId: order.id } });
    expect(requestsForOrder).toHaveLength(1);
  });
});

describe("Discounts", () => {
  it("rejects a waiter applying a discount", async () => {
    const tableId = await createTable("MGR-DISCOUNT-00");
    const order = await sendOrder(tableId);
    const res = await request(app)
      .post(`/api/v1/orders/${order.id}/discount`)
      .set("Authorization", `Bearer ${waiterToken}`)
      .send({ type: "PERCENTAGE", value: 10, reason: "test" });
    expect(res.status).toBe(403);
  });

  it("applies a percentage discount and recalculates the order total", async () => {
    const tableId = await createTable("MGR-DISCOUNT-01");
    const order = await sendOrder(tableId); // subtotal/total 500

    const res = await request(app)
      .post(`/api/v1/orders/${order.id}/discount`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ type: "PERCENTAGE", value: 10, reason: "Loyal customer" });
    expect(res.status).toBe(201);

    const updated = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(updated.discountTotal.toString()).toBe("50");
    expect(updated.total.toString()).toBe("450");
  });

  it("applies a fixed discount capped at the subtotal", async () => {
    const tableId = await createTable("MGR-DISCOUNT-02");
    const order = await sendOrder(tableId); // 500

    const res = await request(app)
      .post(`/api/v1/orders/${order.id}/discount`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ type: "FIXED", value: 10000, reason: "Manager comp" });
    expect(res.status).toBe(201);

    const updated = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(updated.total.toString()).toBe("0");
  });

  it("rejects a percentage discount over 100%", async () => {
    const tableId = await createTable("MGR-DISCOUNT-03");
    const order = await sendOrder(tableId);

    const res = await request(app)
      .post(`/api/v1/orders/${order.id}/discount`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ type: "PERCENTAGE", value: 500, reason: "Fat-fingered" });
    expect(res.status).toBe(400);

    const unchanged = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(unchanged.total.toString()).toBe("500");
  });

  it("caps cumulative discountTotal at subtotal+tax when two discounts are applied to the same order", async () => {
    const tableId = await createTable("MGR-DISCOUNT-04");
    const order = await sendOrder(tableId); // subtotal/total 500

    const first = await request(app)
      .post(`/api/v1/orders/${order.id}/discount`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ type: "FIXED", value: 400, reason: "First discount" });
    expect(first.status).toBe(201);

    const second = await request(app)
      .post(`/api/v1/orders/${order.id}/discount`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ type: "FIXED", value: 400, reason: "Second discount" });
    expect(second.status).toBe(201);

    // Each FIXED discount independently passes the min(value, subtotal)
    // cap, so naively summing would give discountTotal=800 on a subtotal
    // of 500 — the fix clamps the cumulative total at subtotal+tax (500)
    // and floors the charged total at 0, never negative.
    const updated = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(updated.discountTotal.toString()).toBe("500");
    expect(updated.total.toString()).toBe("0");
  });
});

describe("Business day open/close and reports", () => {
  it("rejects opening a second business day while one is already open", async () => {
    const res = await request(app)
      .post("/api/v1/business-days/open")
      .set("Authorization", `Bearer ${ownerToken}`);
    expect(res.status).toBe(409);
  });

  it("closes the day with correct payment totals, then daily/payment reports reflect them", async () => {
    const tableId = await createTable("MGR-BIZDAY-01");
    await sendOrder(tableId); // 500

    const bill = (
      await request(app)
        .post("/api/v1/bills")
        .set("Authorization", `Bearer ${managerToken}`)
        .send({ tableId })
    ).body.data.bill;

    await request(app)
      .post(`/api/v1/tables/${tableId}/bill/print`)
      .set("Authorization", `Bearer ${managerToken}`);

    await request(app)
      .post("/api/v1/payments")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ billId: bill.id, amount: 500, methodCode: "CASH" });

    const close = await request(app)
      .post("/api/v1/business-days/close")
      .set("Authorization", `Bearer ${ownerToken}`);
    expect(close.status).toBe(200);
    expect(close.body.data.isClosed).toBe(true);
    expect(Number(close.body.data.cashTotal)).toBeGreaterThanOrEqual(500);

    const daily = await request(app)
      .get("/api/v1/reports/daily")
      .set("Authorization", `Bearer ${managerToken}`);
    expect(daily.status).toBe(200);
    expect(daily.body.data.businessDay.isClosed).toBe(true);

    const payments = await request(app)
      .get("/api/v1/reports/payments")
      .set("Authorization", `Bearer ${managerToken}`);
    const cashRow = payments.body.data.find((r: { methodCode: string }) => r.methodCode === "CASH");
    expect(Number(cashRow.total)).toBeGreaterThanOrEqual(500);
  });

  it("rejects a waiter viewing reports", async () => {
    const res = await request(app).get("/api/v1/reports/daily").set("Authorization", `Bearer ${waiterToken}`);
    expect(res.status).toBe(403);
  });

  it("includes prior cancellations in the cancellation report", async () => {
    const res = await request(app)
      .get("/api/v1/reports/cancellations")
      .set("Authorization", `Bearer ${managerToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBeGreaterThan(0);
  });
});

describe("Audit log", () => {
  it("rejects a waiter", async () => {
    const res = await request(app).get("/api/v1/audit").set("Authorization", `Bearer ${waiterToken}`);
    expect(res.status).toBe(403);
  });

  it("lists recent actions for a manager", async () => {
    const res = await request(app).get("/api/v1/audit").set("Authorization", `Bearer ${managerToken}`);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data.items)).toBe(true);
    expect(res.body.data.items.some((i: { action: string }) => i.action === "MENU_ITEM_CREATED")).toBe(true);
  });
});

describe("Table management (owner only)", () => {
  it("rejects a manager and a waiter adding a table", async () => {
    const managerRes = await request(app)
      .post("/api/v1/tables")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ number: "MGR-DENIED-01", capacity: 4 });
    expect(managerRes.status).toBe(403);

    const waiterRes = await request(app)
      .post("/api/v1/tables")
      .set("Authorization", `Bearer ${waiterToken}`)
      .send({ number: "MGR-DENIED-02", capacity: 4 });
    expect(waiterRes.status).toBe(403);
  });

  it("lets an owner add a table, then it's visible on the staff grid", async () => {
    const res = await request(app)
      .post("/api/v1/tables")
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ number: "MGR-NEW-01", capacity: 6 });
    expect(res.status).toBe(201);
    expect(res.body.data.isActive).toBe(true);

    const grid = await request(app).get("/api/v1/tables").set("Authorization", `Bearer ${waiterToken}`);
    expect(grid.body.data.some((t: { number: string }) => t.number === "MGR-NEW-01")).toBe(true);
  });

  it("rejects adding a table number that already exists", async () => {
    const res = await request(app)
      .post("/api/v1/tables")
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ number: "MGR-NEW-01", capacity: 2 });
    expect(res.status).toBe(409);
  });

  it("lets an owner remove a table permanently: gone from the floor grid and All tables, and it can't be restored", async () => {
    const created = await request(app)
      .post("/api/v1/tables")
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ number: "MGR-REMOVE-01", capacity: 4 });
    const tableId = created.body.data.id;

    const removed = await request(app)
      .patch(`/api/v1/tables/${tableId}`)
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ isActive: false });
    expect(removed.status).toBe(200);
    expect(removed.body.data.isActive).toBe(false);

    const grid = await request(app).get("/api/v1/tables").set("Authorization", `Bearer ${waiterToken}`);
    expect(grid.body.data.some((t: { id: string }) => t.id === tableId)).toBe(false);
    const allTables = await request(app).get("/api/v1/tables/manage").set("Authorization", `Bearer ${ownerToken}`);
    expect(allTables.status).toBe(200);
    expect(allTables.body.data.some((t: { id: string }) => t.id === tableId)).toBe(false);

    // No restoring, no editing.
    const restore = await request(app)
      .patch(`/api/v1/tables/${tableId}`)
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ isActive: true });
    expect(restore.status).toBe(404);
    expect((await prisma.restaurantTable.findUniqueOrThrow({ where: { id: tableId } })).isActive).toBe(false);

    // Its number stays with its history, so it can't be re-added either.
    const readd = await request(app)
      .post("/api/v1/tables")
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ number: "MGR-REMOVE-01", capacity: 2 });
    expect(readd.status).toBe(409);
    expect(readd.body.error.message).toMatch(/was removed/);
  });

  it("keeps a removed table's paid orders, bill and payment, still showing its table number", async () => {
    // An earlier test in this file closed the business day; sending an order needs one open.
    await prisma.businessDay.updateMany({ where: { isClosed: false }, data: { isClosed: true, closedAt: new Date() } });
    const owner = await prisma.user.findUniqueOrThrow({ where: { email: OWNER.email } });
    await prisma.businessDay.create({ data: { openedById: owner.id } });
    const created = await request(app)
      .post("/api/v1/tables")
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ number: "MGR-REMOVE-HIST", capacity: 2 });
    const tableId = created.body.data.id;
    const order = await sendOrder(tableId);
    const bill = (await request(app).post("/api/v1/bills").set("Authorization", `Bearer ${managerToken}`).send({ tableId })).body
      .data.bill;
    await request(app).post(`/api/v1/tables/${tableId}/bill/print`).set("Authorization", `Bearer ${waiterToken}`);
    const pay = await request(app)
      .post("/api/v1/payments")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ billId: bill.id, amount: Number(bill.total), methodCode: "CASH" });
    expect(pay.status).toBe(201);

    const removed = await request(app)
      .patch(`/api/v1/tables/${tableId}`)
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ isActive: false });
    expect(removed.status).toBe(200);

    const kept = await prisma.order.findUniqueOrThrow({
      where: { id: order.id },
      include: { tableSession: { include: { table: true, bills: { include: { payments: { include: { receipt: true } } } } } } },
    });
    expect(kept.status).toBe("PAID");
    expect(kept.tableSession.table.number).toBe("MGR-REMOVE-HIST");
    expect(kept.tableSession.bills[0]!.payments).toHaveLength(1);
    expect(kept.tableSession.bills[0]!.payments[0]!.receipt).not.toBeNull();
  });

  it("refuses to remove a table that is currently occupied", async () => {
    // An earlier test in this file already closed the day's business day —
    // sending an order requires one currently open.
    await prisma.businessDay.updateMany({ where: { isClosed: false }, data: { isClosed: true, closedAt: new Date() } });
    const owner = await prisma.user.findUniqueOrThrow({ where: { email: OWNER.email } });
    await prisma.businessDay.create({ data: { openedById: owner.id } });

    const created = await request(app)
      .post("/api/v1/tables")
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ number: "MGR-OCCUPIED-01", capacity: 4 });
    const tableId = created.body.data.id;
    await sendOrder(tableId);

    const res = await request(app)
      .patch(`/api/v1/tables/${tableId}`)
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ isActive: false });
    expect(res.status).toBe(409);
    expect((await prisma.restaurantTable.findUniqueOrThrow({ where: { id: tableId } })).isActive).toBe(true);
  });

  it("refuses to remove a table whose session is still open, even if its status isn't OCCUPIED", async () => {
    const created = await request(app)
      .post("/api/v1/tables")
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ number: "MGR-OPEN-SESSION-01", capacity: 2 });
    const tableId = created.body.data.id;
    await sendOrder(tableId);
    // A status that has drifted out of step with the open session must not let it through.
    await prisma.restaurantTable.update({ where: { id: tableId }, data: { status: "AVAILABLE" } });

    const res = await request(app)
      .patch(`/api/v1/tables/${tableId}`)
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ isActive: false });
    expect(res.status).toBe(409);
    expect(res.body.error.message).toMatch(/open order or bill/);
  });
});

describe("Delete user permanently", () => {
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  it("removes the account for good while every historical record keeps the person's name", async () => {
    await prisma.businessDay.updateMany({ where: { isClosed: false }, data: { isClosed: true, closedAt: new Date() } });
    const owner = await prisma.user.findUniqueOrThrow({ where: { email: OWNER.email } });
    await prisma.businessDay.create({ data: { openedById: owner.id } });

    const leaver = await prisma.user.create({
      data: { name: "Leaving Waiter", email: "leaving-waiter@bitbladi.dev", pinHash: await bcrypt.hash("6173", 10), role: "WAITER" },
    });
    const login = await request(app).post("/api/v1/auth/login").send({ email: "leaving-waiter@bitbladi.dev", pin: "6173" });
    expect(login.status).toBe(200);
    // Some history of their own: an order they served.
    const tableId = await createTable("USER-DELETE-01");
    const order = await request(app)
      .post("/api/v1/orders")
      .set(auth(login.body.data.accessToken))
      .send({ tableId, items: [{ menuItemId, quantity: 1 }] });
    expect(order.status).toBe(201);

    const res = await request(app).delete(`/api/v1/users/${leaver.id}`).set(auth(managerToken));
    expect(res.status).toBe(204);

    // Gone from Users, can't sign in, can't be enabled or edited, can't be deleted twice.
    const users = await request(app).get("/api/v1/users").set(auth(managerToken));
    expect(users.body.data.some((u: { id: string }) => u.id === leaver.id)).toBe(false);
    expect((await request(app).post("/api/v1/auth/login").send({ email: "leaving-waiter@bitbladi.dev", pin: "6173" })).status).toBe(401);
    const enable = await request(app).patch(`/api/v1/users/${leaver.id}`).set(auth(managerToken)).send({ isActive: true });
    expect(enable.status).toBe(404);
    expect((await request(app).delete(`/api/v1/users/${leaver.id}`).set(auth(managerToken))).status).toBe(404);

    // History intact, under their name.
    const kept = await prisma.order.findUniqueOrThrow({ where: { id: order.body.data.order.id }, include: { waiter: true } });
    expect(kept.waiter.name).toBe("Leaving Waiter");
    expect(await prisma.auditLog.count({ where: { action: "USER_DELETED", entityId: leaver.id } })).toBe(1);

    // Their PIN is free for someone new.
    const newcomer = await request(app)
      .post("/api/v1/users")
      .set(auth(managerToken))
      .send({ name: "New Hire", pin: "6173", role: "WAITER" });
    expect(newcomer.status).toBe(201);
  });

  it("refuses to delete yourself, an owner (as a manager), or someone with an open cashier shift", async () => {
    const me = await prisma.user.findUniqueOrThrow({ where: { email: MANAGER.email } });
    expect((await request(app).delete(`/api/v1/users/${me.id}`).set(auth(managerToken))).status).toBe(409);

    const owner = await prisma.user.findUniqueOrThrow({ where: { email: OWNER.email } });
    expect((await request(app).delete(`/api/v1/users/${owner.id}`).set(auth(managerToken))).status).toBe(403);

    const cashier = await prisma.user.create({
      data: { name: "On Shift Cashier", email: "on-shift-cashier@bitbladi.dev", pinHash: await bcrypt.hash("6174", 10), role: "CASHIER" },
    });
    const day = await prisma.businessDay.findFirstOrThrow({ where: { isClosed: false } });
    await prisma.cashierShift.create({
      data: { shiftNumber: 960_000 + Math.floor(Math.random() * 30_000), businessDayId: day.id, cashierId: cashier.id },
    });
    const res = await request(app).delete(`/api/v1/users/${cashier.id}`).set(auth(managerToken));
    expect(res.status).toBe(409);
    expect(res.body.error.message).toMatch(/open cashier shift/);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: cashier.id } })).deletedAt).toBeNull();
  });
});

describe("Waitress", () => {
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  it("creates a waitress: a WAITER titled Waitress, with a waiter's permissions", async () => {
    const res = await request(app)
      .post("/api/v1/users")
      .set(auth(managerToken))
      .send({ name: "Amina", pin: "6181", role: "WAITER", title: "WAITRESS" });
    expect(res.status).toBe(201);
    expect(res.body.data.role).toBe("WAITER");
    expect(res.body.data.title).toBe("WAITRESS");

    // Same work as any waiter: she can take an order.
    await prisma.user.update({ where: { id: res.body.data.id }, data: { mustChangePin: false } });
    const login = await request(app).post("/api/v1/auth/login").send({ pin: "6181" });
    expect(login.status).toBe(200);
    expect(login.body.data.user.title).toBe("WAITRESS");
    if (!(await prisma.businessDay.findFirst({ where: { isClosed: false } }))) {
      const owner = await prisma.user.findUniqueOrThrow({ where: { email: OWNER.email } });
      await prisma.businessDay.create({ data: { openedById: owner.id } });
    }
    const tableId = await createTable("WAITRESS-01");
    const order = await request(app)
      .post("/api/v1/orders")
      .set(auth(login.body.data.accessToken))
      .send({ tableId, items: [{ menuItemId, quantity: 1 }] });
    expect(order.status).toBe(201);
  });

  it("switches an existing waiter to waitress and back, and refuses the title on other roles", async () => {
    const waiter = await request(app).post("/api/v1/users").set(auth(managerToken)).send({ name: "Sam", pin: "6182", role: "WAITER" });
    expect(waiter.body.data.title).toBeNull();
    const id = waiter.body.data.id;

    const toWaitress = await request(app).patch(`/api/v1/users/${id}`).set(auth(managerToken)).send({ title: "WAITRESS" });
    expect(toWaitress.body.data.title).toBe("WAITRESS");
    const back = await request(app).patch(`/api/v1/users/${id}`).set(auth(managerToken)).send({ title: null });
    expect(back.body.data.title).toBeNull();

    const cashierWaitress = await request(app)
      .post("/api/v1/users")
      .set(auth(managerToken))
      .send({ name: "Wrong", pin: "6183", role: "CASHIER", title: "WAITRESS" });
    expect(cashierWaitress.status).toBe(400);

    // Moving a waitress to another role drops the title.
    await request(app).patch(`/api/v1/users/${id}`).set(auth(managerToken)).send({ title: "WAITRESS" });
    const moved = await request(app).patch(`/api/v1/users/${id}`).set(auth(managerToken)).send({ role: "CASHIER" });
    expect(moved.body.data.role).toBe("CASHIER");
    expect(moved.body.data.title).toBeNull();
  });
});

describe("The online-orders table", () => {
  it("can't be removed through table management", async () => {
    const online = await prisma.restaurantTable.upsert({
      where: { number: "ONLINE" },
      update: {},
      create: { number: "ONLINE", capacity: 0, kind: "ONLINE" },
    });
    const res = await request(app)
      .patch(`/api/v1/tables/${online.id}`)
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ isActive: false });
    expect(res.status).toBe(409);
    expect((await prisma.restaurantTable.findUniqueOrThrow({ where: { id: online.id } })).isActive).toBe(true);
  });
});
