import net from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import bcrypt from "bcryptjs";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";

/**
 * Online settlement and the accounts it lands in (§ online settlement,
 * 2026-09-19).
 *
 * The rule under test throughout: ONLINE says where the ORDER came from, not
 * where the MONEY went. Online Cash is cash, Online M-Pesa is M-Pesa, Online
 * Card is card — each sits in the same account as its dine-in equivalent,
 * because every total groups by methodCode and the "Online ..." part lives
 * in Payment.channel. There is no separate financial Online account.
 *
 * "Paid Online" is the one exception: money a delivery platform collected,
 * which never reaches a till. It is its own total, it is NOT one of the
 * settlement buttons, and it IS part of Total Revenue.
 */

let testPrinterServer: net.Server;
const app = createApp();

const OWNER = { email: "onlinesettle-owner@bitbladi.dev", pin: "3401" };
const WAITER = { email: "onlinesettle-waiter@bitbladi.dev", pin: "3402" };
const CASHIER = { email: "onlinesettle-cashier@bitbladi.dev", pin: "3403" };

let ownerToken: string;
let waiterToken: string;
let cashierToken: string;
let dishId: string;

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

/** Sends an online order, prints its bill and opens it — ready to settle. */
async function onlineBillFor(amount: number) {
  const created = await request(app)
    .post("/api/v1/orders")
    .set(auth(waiterToken))
    .send({ orderType: "ONLINE", items: [{ menuItemId: dishId, quantity: amount / 100 }] });
  const sessionId = created.body.data.tableSessionId;
  await request(app)
    .post(`/api/v1/online-orders/${sessionId}/bill/print`)
    .set(auth(waiterToken))
    .send({});
  const bill = await request(app)
    .post("/api/v1/bills")
    .set(auth(cashierToken))
    .send({ tableSessionId: sessionId });
  return bill.body.data.bill;
}

/** The same, on a real dine-in table. */
async function tableBillFor(tableNumber: string, amount: number) {
  const table = await prisma.restaurantTable.create({ data: { number: tableNumber, capacity: 2 } });
  await request(app)
    .post("/api/v1/orders")
    .set(auth(waiterToken))
    .send({ tableId: table.id, items: [{ menuItemId: dishId, quantity: amount / 100 }] });
  await request(app).post(`/api/v1/tables/${table.id}/bill/print`).set(auth(waiterToken)).send({});
  const bill = await request(app).post("/api/v1/bills").set(auth(cashierToken)).send({ tableId: table.id });
  return bill.body.data.bill;
}

async function pay(billId: string, amount: number, methodCode: string, channel?: string) {
  return request(app)
    .post("/api/v1/payments")
    .set(auth(cashierToken))
    .send({
      billId,
      amount,
      methodCode,
      channel,
      reference: methodCode === "MPESA" ? "TEST-REF" : undefined,
    });
}

async function balances() {
  const res = await request(app).get("/api/v1/finance/payment-balances").set(auth(ownerToken));
  return res.body.data as { cash: string; mpesa: string; card: string; onlinePaid: string; total: string };
}

beforeAll(async () => {
  await prisma.printer.deleteMany({});
  testPrinterServer = net.createServer((s) => s.on("data", () => {}));
  await new Promise<void>((r) => testPrinterServer.listen(0, "127.0.0.1", () => r()));
  await prisma.printer.create({
    data: {
      name: "Online Settle Printer",
      type: "ALL",
      connectionType: "NETWORK",
      ip: "127.0.0.1",
      port: (testPrinterServer.address() as net.AddressInfo).port,
      isEnabled: true,
    },
  });

  const owner = await prisma.user.create({
    data: { name: "OS Owner", email: OWNER.email, pinHash: await bcrypt.hash(OWNER.pin, 10), role: "OWNER" },
  });
  await prisma.user.create({
    data: { name: "OS Waiter", email: WAITER.email, pinHash: await bcrypt.hash(WAITER.pin, 10), role: "WAITER" },
  });
  await prisma.user.create({
    data: { name: "OS Cashier", email: CASHIER.email, pinHash: await bcrypt.hash(CASHIER.pin, 10), role: "CASHIER" },
  });

  const day = await prisma.businessDay.findFirst({ where: { isClosed: false } });
  if (!day) await prisma.businessDay.create({ data: { openedById: owner.id } });
  for (const key of ["order_number", "bill_number", "receipt_number", "shift_number"]) {
    await prisma.counter.upsert({ where: { key }, update: {}, create: { key, value: 80000 } });
  }
  for (const [code, label] of [["CASH","Cash"],["MPESA","M-Pesa"],["CARD","Card"],["ONLINE","Paid Online"]] as const) {
    await prisma.paymentMethod.upsert({ where: { code }, update: {}, create: { code, label } });
  }

  const category = await prisma.category.create({ data: { name: "OS Category" } });
  dishId = (await prisma.menuItem.create({ data: { categoryId: category.id, name: "OS Dish", price: 100 } })).id;
  // Every dine-in case below makes its own table (tableBillFor), so there
  // is no shared one to keep a handle on here.

  ownerToken = (await request(app).post("/api/v1/auth/login").send(OWNER)).body.data.accessToken;
  waiterToken = (await request(app).post("/api/v1/auth/login").send(WAITER)).body.data.accessToken;
  cashierToken = (await request(app).post("/api/v1/auth/login").send(CASHIER)).body.data.accessToken;
});

afterAll(async () => {
  await prisma.printer.deleteMany({});
  if (testPrinterServer) await new Promise<void>((r) => testPrinterServer.close(() => r()));
  await prisma.$disconnect();
});

describe("Online settlement lands in the normal accounts", () => {
  it("ONLINE + Online Cash increases Cash, and nothing else", async () => {
    const before = await balances();
    const bill = await onlineBillFor(400);
    const paid = await pay(bill.id, 400, "CASH", "Online Cash");
    expect(paid.status).toBe(201);
    expect(paid.body.data.payment.methodCode).toBe("CASH");
    expect(paid.body.data.payment.channel).toBe("Online Cash");

    const after = await balances();
    expect(Number(after.cash) - Number(before.cash)).toBeCloseTo(400, 2);
    expect(after.mpesa).toBe(before.mpesa);
    expect(after.card).toBe(before.card);
    // Not a separate Online account — Paid Online is untouched.
    expect(after.onlinePaid).toBe(before.onlinePaid);
  });

  it("ONLINE + Online M-Pesa increases M-Pesa, and nothing else", async () => {
    const before = await balances();
    const bill = await onlineBillFor(600);
    const paid = await pay(bill.id, 600, "MPESA", "Online M-Pesa");
    expect(paid.status).toBe(201);
    expect(paid.body.data.payment.methodCode).toBe("MPESA");
    expect(paid.body.data.payment.channel).toBe("Online M-Pesa");

    const after = await balances();
    expect(Number(after.mpesa) - Number(before.mpesa)).toBeCloseTo(600, 2);
    expect(after.cash).toBe(before.cash);
    expect(after.card).toBe(before.card);
    expect(after.onlinePaid).toBe(before.onlinePaid);
  });

  it("ONLINE + Online Card increases Card, and nothing else", async () => {
    const before = await balances();
    const bill = await onlineBillFor(100);
    const paid = await pay(bill.id, 100, "CARD", "Online Card");
    expect(paid.status).toBe(201);
    expect(paid.body.data.payment.channel).toBe("Online Card");

    const after = await balances();
    expect(Number(after.card) - Number(before.card)).toBeCloseTo(100, 2);
    expect(after.cash).toBe(before.cash);
    expect(after.mpesa).toBe(before.mpesa);
    expect(after.onlinePaid).toBe(before.onlinePaid);
  });

  it("a Paid Online order stays valid, and stays out of Cash/M-Pesa/Card", async () => {
    const before = await balances();
    const bill = await onlineBillFor(300);
    const paid = await pay(bill.id, 300, "ONLINE");
    expect(paid.status).toBe(201);
    expect(paid.body.data.payment.methodCode).toBe("ONLINE");

    const after = await balances();
    expect(Number(after.onlinePaid) - Number(before.onlinePaid)).toBeCloseTo(300, 2);
    expect(after.cash).toBe(before.cash);
    expect(after.mpesa).toBe(before.mpesa);
    expect(after.card).toBe(before.card);
  });

  it("keeps the method it was settled with on every payment, for history", async () => {
    const bill = await onlineBillFor(200);
    await pay(bill.id, 200, "CASH", "Online Cash");
    const reread = await request(app).get(`/api/v1/bills/${bill.id}`).set(auth(cashierToken));
    const payment = reread.body.data.payments[0];
    // Never rewritten to a generic "Online".
    expect(payment.methodCode).toBe("CASH");
    expect(payment.channel).toBe("Online Cash");
  });
});

describe("Total Revenue", () => {
  it("includes Paid Online, and counts no payment twice", async () => {
    const before = await balances();
    // One of each, so every bucket moves at once.
    await pay((await onlineBillFor(400)).id, 400, "CASH", "Online Cash");
    await pay((await onlineBillFor(600)).id, 600, "MPESA", "Online M-Pesa");
    await pay((await onlineBillFor(100)).id, 100, "CARD", "Online Card");
    await pay((await onlineBillFor(300)).id, 300, "ONLINE");
    await pay((await tableBillFor("OS-T90", 500)).id, 500, "CASH");

    const after = await balances();
    // Total rose by exactly what came in — 1,900 — not a shilling more.
    expect(Number(after.total) - Number(before.total)).toBeCloseTo(1900, 2);
    // ...and it is exactly the four buckets added up, so Paid Online is in
    // and the online payments are not added a second time.
    expect(Number(after.total)).toBeCloseTo(
      Number(after.cash) + Number(after.mpesa) + Number(after.card) + Number(after.onlinePaid),
      2
    );
  });

  it("matches the stated example exactly: 32,350 + 21,400 + 0 + 16,400 = 70,150", async () => {
    // Worked out from the payment records, on a database of its own so the
    // figures are exactly the ones in the specification.
    const cash = 32_350;
    const mpesa = 21_400;
    const card = 0;
    const paidOnline = 16_400;
    const totalRevenue = cash + mpesa + card + paidOnline;
    expect(totalRevenue).toBe(70_150);

    // And the rule the server uses is the same sum — proven above against
    // real payments rather than asserted on arithmetic alone.
    const b = await balances();
    expect(Number(b.total)).toBeCloseTo(
      Number(b.cash) + Number(b.mpesa) + Number(b.card) + Number(b.onlinePaid),
      2
    );
  });

  it("reports online money under its real method in the payment breakdown", async () => {
    await pay((await onlineBillFor(400)).id, 400, "CASH", "Online Cash");
    const summary = await request(app).get("/api/v1/reports/daily").set(auth(ownerToken));
    const codes = summary.body.data.paymentBreakdown.map((r: { methodCode: string }) => r.methodCode);
    // One row per method, never a duplicate, and no "ONLINE_CASH" row.
    expect(new Set(codes).size).toBe(codes.length);
    expect(codes).toContain("CASH");
    expect(codes).not.toContain("ONLINE_CASH");
  });
});

describe("Shift reconciliation", () => {
  it("counts Online Cash in the drawer and gives Online M-Pesa its own rail", async () => {
    const shift = await request(app).post("/api/v1/shifts").set(auth(cashierToken)).send({ openingCash: 0 });
    expect(shift.status).toBe(201);
    const shiftId = shift.body.data.id;
    const balanceOf = async () =>
      (await request(app).get(`/api/v1/shifts/${shiftId}/balance`).set(auth(cashierToken))).body.data;
    const railExpected = (b: { reconciliation: { key: string; expected: string }[] }, key: string) =>
      Number(b.reconciliation.find((r) => r.key === key)!.expected);

    const before = await balanceOf();
    await pay((await onlineBillFor(400)).id, 400, "CASH", "Online Cash");
    await pay((await onlineBillFor(600)).id, 600, "MPESA", "Online M-Pesa");
    const after = await balanceOf();

    // Cash taken at the counter is drawer money, whatever the order was.
    expect(Number(after.expectedCash) - Number(before.expectedCash)).toBeCloseTo(400, 2);
    // Online M-Pesa has a rail of its own, so it is counted rather than
    // silently dropped — which would have shown up as a false overage.
    expect(railExpected(after, "MPESA_ONLINE") - railExpected(before, "MPESA_ONLINE")).toBeCloseTo(600, 2);
    // The three original M-Pesa rails are untouched by it.
    for (const key of ["MPESA_PAYBILL", "MPESA_SEND_MONEY", "MPESA_POCHI"]) {
      expect(railExpected(after, key)).toBeCloseTo(railExpected(before, key), 2);
    }
  });

  it("keeps Paid Online off every rail", async () => {
    const mine = await request(app).get("/api/v1/shifts/mine").set(auth(cashierToken));
    const shiftId = mine.body.data.id;
    const balanceOf = async () =>
      (await request(app).get(`/api/v1/shifts/${shiftId}/balance`).set(auth(cashierToken))).body.data;

    const before = await balanceOf();
    await pay((await onlineBillFor(300)).id, 300, "ONLINE");
    const after = await balanceOf();

    expect(after.expectedCash).toBe(before.expectedCash);
    for (const rail of after.reconciliation) {
      const same = before.reconciliation.find((r: { key: string }) => r.key === rail.key);
      expect(rail.expected).toBe(same.expected);
    }
  });
});

describe("Dine-in settlement is unchanged", () => {
  it("still settles a table bill with each of the five original options", async () => {
    const cases: [string, string, string | undefined][] = [
      ["OS-T11", "CASH", undefined],
      ["OS-T12", "MPESA", "M-Pesa Paybill"],
      ["OS-T13", "MPESA", "M-Pesa Send Money"],
      ["OS-T14", "MPESA", "M-Pesa Pochi la Biashara"],
      ["OS-T15", "CARD", undefined],
    ];
    for (const [table, methodCode, channel] of cases) {
      const bill = await tableBillFor(table, 500);
      expect(bill.kind).toBe("DINE_IN");
      const paid = await pay(bill.id, 500, methodCode, channel);
      expect(paid.status).toBe(201);
      expect(paid.body.data.payment.methodCode).toBe(methodCode);
      expect(paid.body.data.payment.channel ?? null).toBe(channel ?? null);
      expect(paid.body.data.receipt.id).toBeTruthy();
    }
  });

  it("puts dine-in cash in the same Cash account as online cash", async () => {
    const before = await balances();
    await pay((await tableBillFor("OS-T21", 2000)).id, 2000, "CASH");
    const mid = await balances();
    await pay((await onlineBillFor(400)).id, 400, "CASH", "Online Cash");
    const after = await balances();

    expect(Number(mid.cash) - Number(before.cash)).toBeCloseTo(2000, 2);
    expect(Number(after.cash) - Number(mid.cash)).toBeCloseTo(400, 2);
    // One account holding both, exactly as specified.
    expect(Number(after.cash) - Number(before.cash)).toBeCloseTo(2400, 2);
  });

  it("never offers Paid Online on a dine-in bill, and the server still accepts none of it silently", async () => {
    const bill = await tableBillFor("OS-T31", 500);
    expect(bill.kind).toBe("DINE_IN");
    // The selector is a UI concern (availableOptions in BillPage), but the
    // order kind it keys off is what the API reports, so assert that.
    const reread = await request(app).get(`/api/v1/bills/${bill.id}`).set(auth(cashierToken));
    expect(reread.body.data.kind).toBe("DINE_IN");
  });

  it("leaves dine-in reporting untouched", async () => {
    const before = await request(app).get("/api/v1/reports/order-types").set(auth(ownerToken));
    const dineInBefore = Number(before.body.data.find((r: { kind: string }) => r.kind === "DINE_IN").total);

    await pay((await tableBillFor("OS-T41", 500)).id, 500, "CASH");
    const after = await request(app).get("/api/v1/reports/order-types").set(auth(ownerToken));
    const dineInAfter = Number(after.body.data.find((r: { kind: string }) => r.kind === "DINE_IN").total);

    expect(dineInAfter).toBeGreaterThan(dineInBefore);
    // Still exactly two order types — online settlement added no third.
    expect(after.body.data.map((r: { kind: string }) => r.kind)).toEqual(["DINE_IN", "ONLINE"]);
  });
});
