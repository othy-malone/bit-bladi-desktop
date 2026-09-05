import { afterAll, beforeAll, describe, expect, it } from "vitest";
import bcrypt from "bcryptjs";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";

const app = createApp();

const WAITER = { email: "printer-waiter@bitbladi.dev", pin: "1501" };
const CASHIER = { email: "printer-cashier@bitbladi.dev", pin: "1502" };
const MANAGER = { email: "printer-manager@bitbladi.dev", pin: "1503" };

let waiterToken: string;
let cashierToken: string;
let managerToken: string;
let chickenId: string;

async function createTable(number: string) {
  const table = await prisma.restaurantTable.create({ data: { number, capacity: 4 } });
  return table.id;
}

async function sendOrder(tableId: string, quantity = 1, menuItemId = chickenId) {
  const res = await request(app)
    .post("/api/v1/orders")
    .set("Authorization", `Bearer ${waiterToken}`)
    .send({ tableId, items: [{ menuItemId, quantity }] });
  return res.body.data;
}

beforeAll(async () => {
  const waiterPinHash = await bcrypt.hash(WAITER.pin, 10);
  const cashierPinHash = await bcrypt.hash(CASHIER.pin, 10);
  const managerPinHash = await bcrypt.hash(MANAGER.pin, 10);
  const ownerPinHash = await bcrypt.hash("1504", 10);
  await prisma.user.create({
    data: { name: "Printer Test Waiter", email: WAITER.email, pinHash: waiterPinHash, role: "WAITER" },
  });
  await prisma.user.create({
    data: { name: "Printer Test Cashier", email: CASHIER.email, pinHash: cashierPinHash, role: "CASHIER" },
  });
  await prisma.user.create({
    data: { name: "Printer Test Manager", email: MANAGER.email, pinHash: managerPinHash, role: "MANAGER" },
  });
  const owner = await prisma.user.create({
    data: { name: "Printer Test Owner", email: "printer-owner@bitbladi.dev", pinHash: ownerPinHash, role: "OWNER" },
  });
  await prisma.businessDay.create({ data: { openedById: owner.id } });

  const category = await prisma.category.create({ data: { name: "Printer Test Category" } });
  const chicken = await prisma.menuItem.create({
    data: { categoryId: category.id, name: "Printer Test Chicken", price: 500 },
  });
  chickenId = chicken.id;

  for (const [code, label] of [
    ["CASH", "Cash"],
    ["MPESA", "M-Pesa"],
    ["CARD", "Card"],
  ] as const) {
    await prisma.paymentMethod.upsert({ where: { code }, update: {}, create: { code, label } });
  }

  await prisma.counter.upsert({
    where: { key: "order_number" },
    update: {},
    create: { key: "order_number", value: 70000 },
  });
  await prisma.counter.upsert({
    where: { key: "receipt_number" },
    update: {},
    create: { key: "receipt_number", value: 70000 },
  });
  await prisma.counter.upsert({
    where: { key: "bill_number" },
    update: {},
    create: { key: "bill_number", value: 0 },
  });

  waiterToken = (await request(app).post("/api/v1/auth/login").send(WAITER)).body.data.accessToken;
  cashierToken = (await request(app).post("/api/v1/auth/login").send(CASHIER)).body.data.accessToken;
  managerToken = (await request(app).post("/api/v1/auth/login").send(MANAGER)).body.data.accessToken;
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("Printer settings", () => {
  it("rejects a waiter and a cashier (printer management is manager/owner only)", async () => {
    const waiterRes = await request(app).get("/api/v1/printers").set("Authorization", `Bearer ${waiterToken}`);
    expect(waiterRes.status).toBe(403);
    const cashierRes = await request(app).get("/api/v1/printers").set("Authorization", `Bearer ${cashierToken}`);
    expect(cashierRes.status).toBe(403);
  });

  it("lets a manager create and update the one printer, defaulting to type ALL", async () => {
    const created = await request(app)
      .post("/api/v1/printers")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ name: "Front Counter", ip: "10.0.0.5" });
    expect(created.status).toBe(201);
    expect(created.body.data.type).toBe("ALL");
    expect(created.body.data.port).toBe(9100);

    const updated = await request(app)
      .patch(`/api/v1/printers/${created.body.data.id}`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ isEnabled: false });
    expect(updated.status).toBe(200);
    expect(updated.body.data.isEnabled).toBe(false);

    // Re-enable so it doesn't affect other tests sharing this printer row.
    await request(app)
      .patch(`/api/v1/printers/${created.body.data.id}`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ isEnabled: true });
  });
});

describe("One printer handles both KOT and RECEIPT (one-printer mode)", () => {
  it("prints the KOT on SEND ORDER using the single ALL-type printer", async () => {
    const tableId = await createTable("PRINTER-ONE-01");
    const created = await sendOrder(tableId, 1);
    expect(created.order.kotPrintedAt).not.toBeNull();
    expect(created.order.kotPrintFailedAt).toBeNull();
  });

  it("prints the receipt on the same printer after payment", async () => {
    const tableId = await createTable("PRINTER-ONE-02");
    await sendOrder(tableId, 1);
    const bill = (
      await request(app).post("/api/v1/bills").set("Authorization", `Bearer ${cashierToken}`).send({ tableId })
    ).body.data.bill;
    await request(app)
      .post(`/api/v1/tables/${tableId}/bill/print`)
      .set("Authorization", `Bearer ${waiterToken}`);

    const payment = await request(app)
      .post("/api/v1/payments")
      .set("Authorization", `Bearer ${cashierToken}`)
      .send({ billId: bill.id, amount: 500, methodCode: "CASH", idempotencyKey: `printer-${tableId}` });

    expect(payment.status).toBe(201);
    expect(payment.body.data.receipt.printedAt).not.toBeNull();
    expect(payment.body.data.receipt.printFailedAt).toBeNull();
  });
});

describe("Additional items on an already-sent table", () => {
  it("only includes the newly added item on the additional KOT — original items are not reprinted", async () => {
    const tableId = await createTable("PRINTER-ADD-01");
    const first = await sendOrder(tableId, 1);
    expect(first.order.items).toHaveLength(1);

    const second = await sendOrder(tableId, 1); // a second round on the same table
    expect(second.order.id).not.toBe(first.order.id); // separate Order + KOT per round (see design decision)
    expect(second.order.items).toHaveLength(1);
    expect(second.order.items[0].name).toBe("Printer Test Chicken");

    // Both rounds still roll up into one bill for this table's session.
    const bill = (
      await request(app).post("/api/v1/bills").set("Authorization", `Bearer ${cashierToken}`).send({ tableId })
    ).body.data.bill;
    expect(bill.orders.map((o: { id: string }) => o.id).sort()).toEqual(
      [first.order.id, second.order.id].sort()
    );
  });
});

describe("GET /api/v1/orders/search", () => {
  it("lets a waiter search too (a waiter can now settle payment directly, same as a cashier)", async () => {
    const tableId = await createTable("PRINTER-SEARCH-WAITER-01");
    const created = await sendOrder(tableId, 1);

    const res = await request(app)
      .get(`/api/v1/orders/search?orderNumber=${created.order.orderNumber}`)
      .set("Authorization", `Bearer ${waiterToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data.tableId).toBe(tableId);
  });

  it("404s for an order number that doesn't exist", async () => {
    const res = await request(app)
      .get("/api/v1/orders/search?orderNumber=999999")
      .set("Authorization", `Bearer ${cashierToken}`);
    expect(res.status).toBe(404);
  });

  it("finds the table for a real order number", async () => {
    const tableId = await createTable("PRINTER-SEARCH-01");
    const created = await sendOrder(tableId, 1);

    const res = await request(app)
      .get(`/api/v1/orders/search?orderNumber=${created.order.orderNumber}`)
      .set("Authorization", `Bearer ${cashierToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data.tableId).toBe(tableId);
    expect(res.body.data.order.orderNumber).toBe(created.order.orderNumber);
  });
});
