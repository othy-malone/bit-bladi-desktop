import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import bcrypt from "bcryptjs";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";

/**
 * Production hardening, the operational group: health that checks the
 * database (M5), request ids (H2), the 99-per-line cap (M1), one print for
 * two simultaneous Print Bill presses (L1), the verify-payments list (H4),
 * and the business-day status + one close for two simultaneous presses (H1).
 */

const app = createApp();

// Distinct from every other test file (test.db is shared; PIN sign-in looks across all users).
const WAITER = { email: "hard-waiter@bitbladi.dev", pin: "2501" };
const CASHIER = { email: "hard-cashier@bitbladi.dev", pin: "2502" };
const MANAGER = { email: "hard-manager@bitbladi.dev", pin: "2503" };

let waiterToken: string;
let cashierToken: string;
let managerToken: string;
let managerId: string;
let dishId: string;
let tableCount = 0;

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

async function login(pin: string) {
  return (await request(app).post("/api/v1/auth/login").send({ pin })).body.data.accessToken as string;
}

async function freshTable() {
  tableCount += 1;
  return (await prisma.restaurantTable.create({ data: { number: `HARD-${tableCount}`, capacity: 4 } })).id;
}

async function sendOrder(tableId: string, quantity = 1) {
  return request(app).post("/api/v1/orders").set(auth(waiterToken)).send({ tableId, items: [{ menuItemId: dishId, quantity }] });
}

async function printAndOpenBill(tableId: string) {
  await request(app).post(`/api/v1/tables/${tableId}/bill/print`).set(auth(waiterToken)).send({});
  return (await request(app).post("/api/v1/bills").set(auth(cashierToken)).send({ tableId })).body.data.bill as {
    id: string;
    total: string;
  };
}

beforeAll(async () => {
  const hash = (pin: string) => bcrypt.hash(pin, 10);
  await prisma.user.create({ data: { name: "Hard Waiter", email: WAITER.email, pinHash: await hash(WAITER.pin), role: "WAITER" } });
  await prisma.user.create({ data: { name: "Hard Cashier", email: CASHIER.email, pinHash: await hash(CASHIER.pin), role: "CASHIER" } });
  const manager = await prisma.user.create({
    data: { name: "Hard Manager", email: MANAGER.email, pinHash: await hash(MANAGER.pin), role: "MANAGER" },
  });
  managerId = manager.id;

  // A day of our own (closed again at the end of this file and replaced).
  await prisma.businessDay.updateMany({ where: { isClosed: false }, data: { isClosed: true, closedAt: new Date() } });
  await prisma.businessDay.create({ data: { openedById: manager.id } });

  for (const [key, value] of [["order_number", 130000], ["bill_number", 0], ["receipt_number", 135000], ["shift_number", 0]] as const) {
    await prisma.counter.upsert({ where: { key }, update: {}, create: { key, value } });
  }
  for (const [code, label] of [["CASH", "Cash"], ["MPESA", "M-Pesa"], ["CARD", "Card"]] as const) {
    await prisma.paymentMethod.upsert({ where: { code }, update: {}, create: { code, label } });
  }
  // Same row settings.test.ts creates — whichever file runs first, both see the same settings.
  await prisma.restaurantSettings.upsert({
    where: { id: "default" },
    update: {},
    create: {
      id: "default",
      name: "Bit Bladi",
      phone: "+254 700 000000",
      address: "Nairobi, Kenya",
      hours: JSON.stringify({ mon: "10:00-22:00" }),
      socials: JSON.stringify({ instagram: "https://instagram.com/bitbladi" }),
    },
  });
  const category = await prisma.category.create({ data: { name: "Hardening Test Menu" } });
  dishId = (await prisma.menuItem.create({ data: { categoryId: category.id, name: "Hardening Dish", price: 500 } })).id;

  waiterToken = await login(WAITER.pin);
  cashierToken = await login(CASHIER.pin);
  managerToken = await login(MANAGER.pin);
}, 60_000);

afterAll(async () => {
  await prisma.restaurantSettings.update({ where: { id: "default" }, data: { businessDayWarnHours: 18 } });
  if (!(await prisma.businessDay.findFirst({ where: { isClosed: false } }))) {
    await prisma.businessDay.create({ data: { openedById: managerId } });
  }
  await prisma.$disconnect();
});

describe("health and request ids (M5, H2)", () => {
  it("is HEALTHY only when the database answers, and says so plainly when it doesn't", async () => {
    const ok = await request(app).get("/api/v1/health");
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({ status: "HEALTHY", database: "ok" });

    const spy = vi.spyOn(prisma, "$queryRawUnsafe").mockRejectedValueOnce(new Error("database is locked"));
    const down = await request(app).get("/api/v1/health");
    spy.mockRestore();
    expect(down.status).toBe(503);
    expect(down.body.data).toMatchObject({ status: "DATABASE_UNAVAILABLE", database: "unavailable" });
    expect(JSON.stringify(down.body)).not.toContain("locked");
  });

  it("gives every response a request id to match against the server log", async () => {
    const res = await request(app).get("/api/v1/health");
    expect(res.headers["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe("order quantity (M1)", () => {
  it("refuses more than 99 of one item, and still accepts 99", async () => {
    const tableId = await freshTable();
    const tooMany = await sendOrder(tableId, 100);
    expect(tooMany.status).toBe(400);
    const most = await sendOrder(tableId, 99);
    expect(most.status).toBe(201);
  });
});

describe("two Print Bill presses at the same moment (L1)", () => {
  it("print once, with one number and one audit entry — the other press is told it's already printed", async () => {
    const tableId = await freshTable();
    expect((await sendOrder(tableId)).status).toBe(201);

    const [a, b] = await Promise.all([
      request(app).post(`/api/v1/tables/${tableId}/bill/print`).set(auth(waiterToken)).send({}),
      request(app).post(`/api/v1/tables/${tableId}/bill/print`).set(auth(waiterToken)).send({}),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect([a, b].find((r) => r.status === 409)!.body.error.code).toBe("BILL_ALREADY_PRINTED");

    const session = await prisma.tableSession.findFirstOrThrow({ where: { tableId, closedAt: null } });
    expect(session.billNumber).not.toBeNull();
    expect(await prisma.auditLog.count({ where: { entityId: session.id, action: "BILL_PRINTED" } })).toBe(1);
  });
});

describe("payments waiting to be verified (H4)", () => {
  it("lists M-Pesa payments until someone other than the recorder confirms them", async () => {
    const tableId = await freshTable();
    await sendOrder(tableId);
    const bill = await printAndOpenBill(tableId);
    const pay = await request(app)
      .post("/api/v1/payments")
      .set(auth(cashierToken))
      .send({ billId: bill.id, amount: Number(bill.total), methodCode: "MPESA", channel: "M-Pesa Paybill", reference: "HARD7Q2X" });
    expect(pay.status).toBe(201);
    const paymentId = pay.body.data.payment.id as string;

    const list = await request(app).get("/api/v1/payments/unconfirmed").set(auth(managerToken));
    expect(list.status).toBe(200);
    const row = list.body.data.find((p: { paymentId: string }) => p.paymentId === paymentId);
    expect(row).toMatchObject({ methodCode: "MPESA", reference: "HARD7Q2X", amount: "500", cashierName: "Hard Cashier" });

    expect((await request(app).get("/api/v1/payments/unconfirmed").set(auth(waiterToken))).status).toBe(403);
    // The person who recorded it can't also confirm it.
    expect((await request(app).post(`/api/v1/payments/${paymentId}/confirm`).set(auth(cashierToken))).status).toBe(403);

    const confirm = await request(app).post(`/api/v1/payments/${paymentId}/confirm`).set(auth(managerToken));
    expect(confirm.status).toBe(200);
    const after = await request(app).get("/api/v1/payments/unconfirmed").set(auth(managerToken));
    expect(after.body.data.some((p: { paymentId: string }) => p.paymentId === paymentId)).toBe(false);
  });

  it("leaves cash out unless asked for it", async () => {
    const tableId = await freshTable();
    await sendOrder(tableId);
    const bill = await printAndOpenBill(tableId);
    const pay = await request(app)
      .post("/api/v1/payments")
      .set(auth(cashierToken))
      .send({ billId: bill.id, amount: Number(bill.total), methodCode: "CASH" });
    const paymentId = pay.body.data.payment.id as string;
    const nonCash = await request(app).get("/api/v1/payments/unconfirmed").set(auth(managerToken));
    expect(nonCash.body.data.some((p: { paymentId: string }) => p.paymentId === paymentId)).toBe(false);
    const all = await request(app).get("/api/v1/payments/unconfirmed?includeCash=true").set(auth(managerToken));
    expect(all.body.data.some((p: { paymentId: string }) => p.paymentId === paymentId)).toBe(true);
  });
});

describe("the business day (H1)", () => {
  it("every role can see whether the day is open, and when it has been open too long", async () => {
    const fine = await request(app).get("/api/v1/business-days/status").set(auth(waiterToken));
    expect(fine.status).toBe(200);
    expect(fine.body.data).toMatchObject({ isOpen: true, isOverdue: false, warnAfterHours: 18 });

    const day = await prisma.businessDay.findFirstOrThrow({ where: { isClosed: false } });
    await prisma.businessDay.update({ where: { id: day.id }, data: { openedAt: new Date(Date.now() - 3 * 3_600_000) } });
    const setWarn = await request(app).patch("/api/v1/settings").set(auth(managerToken)).send({ businessDayWarnHours: 1 });
    expect(setWarn.status).toBe(200);

    const overdue = await request(app).get("/api/v1/business-days/status").set(auth(cashierToken));
    expect(overdue.body.data.isOverdue).toBe(true);
    expect(overdue.body.data.hoursOpen).toBeGreaterThanOrEqual(3);
  });

  it("two managers closing the day at the same moment close it once", async () => {
    const day = await prisma.businessDay.findFirstOrThrow({ where: { isClosed: false } });
    const [a, b] = await Promise.all([
      request(app).post("/api/v1/business-days/close").set(auth(managerToken)).send({}),
      request(app).post("/api/v1/business-days/close").set(auth(managerToken)).send({}),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(await prisma.auditLog.count({ where: { entityId: day.id, action: "BUSINESS_DAY_CLOSED" } })).toBe(1);
    expect((await prisma.businessDay.findUniqueOrThrow({ where: { id: day.id } })).isClosed).toBe(true);
  });
});
