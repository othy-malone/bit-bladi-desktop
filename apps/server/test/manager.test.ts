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
});

describe("User management", () => {
  it("lets a manager create a waiter but not an owner", async () => {
    const okRes = await request(app)
      .post("/api/v1/users")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ name: "New Waiter", email: "new-waiter@bitbladi.dev", pin: "1404", role: "WAITER" });
    expect(okRes.status).toBe(201);

    const forbidden = await request(app)
      .post("/api/v1/users")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ name: "New Owner", email: "new-owner@bitbladi.dev", pin: "1405", role: "OWNER" });
    expect(forbidden.status).toBe(403);
  });

  it("lets an owner create another owner", async () => {
    const res = await request(app)
      .post("/api/v1/users")
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ name: "Second Owner", email: "second-owner@bitbladi.dev", pin: "1406", role: "OWNER" });
    expect(res.status).toBe(201);
  });

  it("rejects a PIN already used by another active staff member", async () => {
    const res = await request(app)
      .post("/api/v1/users")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ name: "PIN Clash", email: "pin-clash@bitbladi.dev", pin: WAITER.pin, role: "WAITER" });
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
    const waiter = await prisma.user.findUniqueOrThrow({ where: { email: "new-waiter@bitbladi.dev" } });
    const res = await request(app)
      .patch(`/api/v1/users/${waiter.id}`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ isActive: false });
    expect(res.status).toBe(200);
    expect(res.body.data.isActive).toBe(false);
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
