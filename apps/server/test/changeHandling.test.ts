import { afterAll, beforeAll, describe, expect, it } from "vitest";
import bcrypt from "bcryptjs";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { moneyReceivedByMethod } from "../src/services/paymentTotals.js";

/**
 * Regression suite for the one rule every total must follow:
 *
 *   amount handed over by the customer − change returned = payment received
 *
 * A KES 800 bill paid with KES 1,000 is an 800 sale, everywhere: the bill,
 * the payment record, shift totals, cash expected, business-day totals,
 * every report, balances, refunds. Test files run one at a time
 * (fileParallelism: false), so the before/after deltas below only ever see
 * this file's own payments.
 */

const app = createApp();

// Distinct PIN range — test.db is shared across files and never reset.
const WAITER = { email: "chg-waiter@bitbladi.dev", pin: "2291" };
const CASHIER = { email: "chg-cashier@bitbladi.dev", pin: "2292" };
const MANAGER = { email: "chg-manager@bitbladi.dev", pin: "2293" };
const SHIFT_CASHIER = { email: "chg-shift-cashier@bitbladi.dev", pin: "2294" };

let waiterToken: string;
let cashierToken: string;
let managerToken: string;
let shiftCashierToken: string;
let cashierId: string;
let item800: string;
let item1200: string;
let tableCounter = 0;
let fileStart: Date;

async function login(a: { email: string; pin: string }) {
  const res = await request(app).post("/api/v1/auth/login").send(a);
  return res.body.data.accessToken as string;
}

/** A real bill: waiter orders and prints, the cashier opens it at the till. */
async function billFor(items: { menuItemId: string; quantity: number }[], asCashier = cashierToken) {
  tableCounter += 1;
  const table = await prisma.restaurantTable.create({ data: { number: `CHG-${tableCounter}`, capacity: 4 } });
  await request(app).post("/api/v1/orders").set("Authorization", `Bearer ${waiterToken}`).send({ tableId: table.id, items });
  await request(app).post(`/api/v1/tables/${table.id}/bill/print`).set("Authorization", `Bearer ${waiterToken}`);
  const bill = await request(app).post("/api/v1/bills").set("Authorization", `Bearer ${asCashier}`).send({ tableId: table.id });
  return bill.body.data.bill as { id: string; billNumber: number; total: string };
}

async function pay(
  billId: string,
  amount: number,
  method: "CASH" | "MPESA" | "CARD" = "CASH",
  token = cashierToken
) {
  const extra = method === "MPESA" ? { channel: "M-Pesa Paybill", reference: `CHG${Date.now()}${amount}` } : {};
  return request(app)
    .post("/api/v1/payments")
    .set("Authorization", `Bearer ${token}`)
    .send({ billId, amount, methodCode: method, ...extra });
}

const num = (v: unknown) => Number(v ?? 0);

/** Every place money-received is reported, in one snapshot. */
async function snapshot() {
  const auth = { Authorization: `Bearer ${managerToken}` };
  const [daily, payments, staff, cash, balances, analytics] = await Promise.all([
    request(app).get("/api/v1/reports/daily").set(auth),
    request(app).get("/api/v1/reports/payments").set(auth),
    request(app).get("/api/v1/reports/staff").set(auth),
    request(app).get("/api/v1/business-days/cash-balance").set(auth),
    request(app).get("/api/v1/finance/payment-balances").set(auth),
    request(app).get("/api/v1/finance/sales-analytics?period=DAILY").set(auth),
  ]);
  const byMethod = (rows: { methodCode: string; total?: string; amount?: string }[], code: string) =>
    num(rows.find((r) => r.methodCode === code)?.total ?? rows.find((r) => r.methodCode === code)?.amount);
  const money = await moneyReceivedByMethod({ gte: fileStart });
  return {
    dailyTotal: num(daily.body.data.totalSales),
    dailyCash: byMethod(daily.body.data.paymentBreakdown, "CASH"),
    reportCash: byMethod(payments.body.data, "CASH"),
    reportMpesa: byMethod(payments.body.data, "MPESA"),
    staffCashier: num(
      (staff.body.data as { userId: string; role: string; totalAmount: string }[]).find(
        (r) => r.userId === cashierId && r.role === "CASHIER"
      )?.totalAmount
    ),
    cashSales: num(cash.body.data.cashSales),
    expectedCash: num(cash.body.data.expectedCash),
    balanceCash: num(balances.body.data.cash),
    balanceMpesa: num(balances.body.data.mpesa),
    analyticsCash: byMethod(analytics.body.data.paymentBreakdown, "CASH"),
    closeCash: money.CASH.net,
    closeMpesa: money.MPESA.net,
  };
}

function delta(before: Awaited<ReturnType<typeof snapshot>>, after: Awaited<ReturnType<typeof snapshot>>) {
  return Object.fromEntries(
    Object.keys(before).map((k) => [k, Math.round((after[k as keyof typeof after] - before[k as keyof typeof before]) * 100) / 100])
  ) as Record<keyof typeof before, number>;
}

beforeAll(async () => {
  fileStart = new Date();
  const hash = (pin: string) => bcrypt.hash(pin, 10);
  await prisma.user.create({ data: { name: "Chg Waiter", email: WAITER.email, pinHash: await hash(WAITER.pin), role: "WAITER" } });
  const cashier = await prisma.user.create({
    data: { name: "Chg Cashier", email: CASHIER.email, pinHash: await hash(CASHIER.pin), role: "CASHIER" },
  });
  const manager = await prisma.user.create({
    data: { name: "Chg Manager", email: MANAGER.email, pinHash: await hash(MANAGER.pin), role: "MANAGER" },
  });
  await prisma.user.create({
    data: { name: "Chg Shift Cashier", email: SHIFT_CASHIER.email, pinHash: await hash(SHIFT_CASHIER.pin), role: "CASHIER" },
  });
  cashierId = cashier.id;

  if (!(await prisma.businessDay.findFirst({ where: { isClosed: false } }))) {
    await prisma.businessDay.create({ data: { openedById: manager.id } });
  }
  for (const [key, value] of [
    ["order_number", 90000],
    ["bill_number", 0],
    ["receipt_number", 95000],
    ["shift_number", 0],
  ] as const) {
    await prisma.counter.upsert({ where: { key }, update: {}, create: { key, value } });
  }
  for (const [code, label] of [["CASH", "Cash"], ["MPESA", "M-Pesa"], ["CARD", "Card"]] as const) {
    await prisma.paymentMethod.upsert({ where: { code }, update: {}, create: { code, label } });
  }
  const cat = await prisma.category.create({ data: { name: "Change Handling Test Menu" } });
  item800 = (await prisma.menuItem.create({ data: { categoryId: cat.id, name: "Chg Dish 800", price: 800 } })).id;
  item1200 = (await prisma.menuItem.create({ data: { categoryId: cat.id, name: "Chg Dish 1200", price: 1200 } })).id;

  waiterToken = await login(WAITER);
  cashierToken = await login(CASHIER);
  managerToken = await login(MANAGER);
  shiftCashierToken = await login(SHIFT_CASHIER);
}, 60_000);

afterAll(async () => {
  await prisma.$disconnect();
});

describe("Payment received = amount handed over − change returned", () => {
  it("1. exact payment, no change: received equals what was handed over", async () => {
    const before = await snapshot();
    const bill = await billFor([{ menuItemId: item800, quantity: 1 }]);
    const res = await pay(bill.id, 800);

    expect(res.status).toBe(201);
    expect(res.body.data.change).toBe("0");
    expect(res.body.data.payment).toMatchObject({ amount: "800", amountTendered: "800", change: "0" });
    expect(res.body.data.bill).toMatchObject({ status: "PAID", amountPaid: "800", balance: "0" });

    const d = delta(before, await snapshot());
    expect(d.dailyTotal).toBe(800);
    expect(d.reportCash).toBe(800);
    expect(d.cashSales).toBe(800);
    expect(d.closeCash).toBe(800);
  });

  it("2. customer pays more cash and receives change: only the bill amount counts, everywhere", async () => {
    const before = await snapshot();
    const bill = await billFor([{ menuItemId: item800, quantity: 1 }]);
    const res = await pay(bill.id, 1000);

    // The cashier is told to hand back 200; the payment is an 800 payment.
    expect(res.body.data.change).toBe("200");
    expect(res.body.data.payment).toMatchObject({ amount: "800", amountTendered: "1000", change: "200" });
    expect(res.body.data.bill).toMatchObject({ status: "PAID", amountPaid: "800", balance: "0" });

    // The stored record is the untouched fact of what happened.
    const stored = await prisma.payment.findUniqueOrThrow({ where: { id: res.body.data.payment.id } });
    expect(stored.amount.toString()).toBe("1000");
    expect(stored.change.toString()).toBe("200");

    // Every total moved by 800 — not 1,000.
    const d = delta(before, await snapshot());
    expect(d).toMatchObject({
      dailyTotal: 800,
      dailyCash: 800,
      reportCash: 800,
      staffCashier: 800,
      cashSales: 800,
      expectedCash: 800,
      balanceCash: 800,
      analyticsCash: 800,
      closeCash: 800,
    });

    // Bill ownership ledger + audit trail say the same.
    const ledger = await request(app).get("/api/v1/bills/ledger").set("Authorization", `Bearer ${managerToken}`);
    const row = ledger.body.data.find((b: { billId: string }) => b.billId === bill.id);
    expect(row).toMatchObject({ amountDue: "800.00", amountReceived: "800.00", difference: "0.00" });
    expect(row.payments[0]).toMatchObject({ amount: "800", amountTendered: "1000", change: "200" });

    const audit = await prisma.auditLog.findFirstOrThrow({ where: { entityId: stored.id, action: "PAYMENT_CREATED" } });
    expect(JSON.parse(audit.newValue!)).toMatchObject({ amount: "800.00", amountTendered: "1000", change: "200" });
  });

  it("3. M-Pesa payment: no change ever — an exact payment counts in full, an overpayment is refused", async () => {
    const before = await snapshot();
    const bill = await billFor([{ menuItemId: item800, quantity: 1 }]);
    const res = await pay(bill.id, 800, "MPESA");
    expect(res.status).toBe(201);
    expect(res.body.data.change).toBe("0");
    expect(res.body.data.payment).toMatchObject({ amount: "800", amountTendered: "800", change: "0" });

    const d = delta(before, await snapshot());
    expect(d.reportMpesa).toBe(800);
    expect(d.balanceMpesa).toBe(800);
    expect(d.closeMpesa).toBe(800);
    expect(d.reportCash).toBe(0);
    expect(d.cashSales).toBe(0); // nothing touched the cash drawer

    // Sending 1,000 over M-Pesa for an 800 bill would need 200 in cash change — refused.
    const other = await billFor([{ menuItemId: item800, quantity: 1 }]);
    const overMpesa = await pay(other.id, 1000, "MPESA");
    expect(overMpesa.status).toBe(400);
    expect(overMpesa.body.error.message).toContain("no change");
    const overCard = await pay(other.id, 900, "CARD");
    expect(overCard.status).toBe(400);
    const untouched = await request(app).get(`/api/v1/bills/${other.id}`).set("Authorization", `Bearer ${cashierToken}`);
    expect(untouched.body.data.payments).toHaveLength(0);
  });

  it("4. multiple payments covering one bill: the bill and every total add up to the bill, not to what was handed over", async () => {
    const before = await snapshot();
    const bill = await billFor([
      { menuItemId: item800, quantity: 1 },
      { menuItemId: item1200, quantity: 1 },
    ]); // KES 2,000
    expect(bill.total).toBe("2000");

    const first = await pay(bill.id, 500); // cash
    expect(first.body.data.bill).toMatchObject({ status: "OPEN", amountPaid: "500", balance: "1500" });

    const second = await pay(bill.id, 1000, "MPESA");
    expect(second.body.data.bill).toMatchObject({ amountPaid: "1500", balance: "500" });

    const mpesaTooMuch = await pay(bill.id, 600, "MPESA"); // balance is 500
    expect(mpesaTooMuch.status).toBe(400);

    const last = await pay(bill.id, 1000); // cash, 500 owed → 500 change
    expect(last.body.data.change).toBe("500");
    expect(last.body.data.payment).toMatchObject({ amount: "500", amountTendered: "1000", change: "500" });
    expect(last.body.data.bill).toMatchObject({ status: "PAID", amountPaid: "2000", balance: "0" });
    expect(last.body.data.bill.payments.map((p: { amount: string }) => p.amount)).toEqual(["500", "1000", "500"]);

    const d = delta(before, await snapshot());
    expect(d).toMatchObject({ dailyTotal: 2000, reportCash: 1000, reportMpesa: 1000, cashSales: 1000, closeCash: 1000, closeMpesa: 1000 });

    const ledger = await request(app).get("/api/v1/bills/ledger").set("Authorization", `Bearer ${managerToken}`);
    expect(ledger.body.data.find((b: { billId: string }) => b.billId === bill.id)).toMatchObject({
      amountReceived: "2000.00",
      difference: "0.00",
    });
  });

  it("5. refund after a cash payment with change: at most what was received, and it comes back out of every total", async () => {
    const bill = await billFor([{ menuItemId: item800, quantity: 1 }]);
    const payment = (await pay(bill.id, 1000)).body.data.payment as { id: string; amount: string };
    expect(payment.amount).toBe("800");

    // The customer handed over 1,000 but only 800 was ever kept.
    const tooMuch = await request(app)
      .post("/api/v1/refunds")
      .set("Authorization", `Bearer ${cashierToken}`)
      .send({ paymentId: payment.id, amount: 900, reason: "Trying to refund the change too" });
    expect(tooMuch.status).toBe(400);
    expect(tooMuch.body.error.message).toContain("800.00");

    const requested = await request(app)
      .post("/api/v1/refunds")
      .set("Authorization", `Bearer ${cashierToken}`)
      .send({ paymentId: payment.id, amount: 800, reason: "Dish sent back, full refund" });
    expect(requested.status).toBe(201);
    expect(requested.body.data.paymentAmount).toBe("800");
    await request(app)
      .post(`/api/v1/refunds/${requested.body.data.id}/approve`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ decisionReason: "Kitchen confirmed the dish was wrong" });

    const before = await snapshot();
    const done = await request(app)
      .post(`/api/v1/refunds/${requested.body.data.id}/complete`)
      .set("Authorization", `Bearer ${cashierToken}`);
    expect(done.status).toBe(200);

    const d = delta(before, await snapshot());
    expect(d).toMatchObject({
      dailyTotal: -800,
      reportCash: -800,
      cashSales: -800,
      expectedCash: -800,
      balanceCash: -800,
      closeCash: -800,
    });

    const again = await request(app)
      .post("/api/v1/refunds")
      .set("Authorization", `Bearer ${cashierToken}`)
      .send({ paymentId: payment.id, amount: 1, reason: "One more shilling" });
    expect(again.status).toBe(400);
  });

  it("6. shift closing after cash payments with change: expected cash is float + bills, so a correct drawer balances", async () => {
    const opened = await request(app)
      .post("/api/v1/shifts")
      .set("Authorization", `Bearer ${shiftCashierToken}`)
      .send({ openingCash: 1000 });
    expect(opened.status).toBe(201);
    const shiftId = opened.body.data.id as string;

    const a = await billFor([{ menuItemId: item800, quantity: 1 }], shiftCashierToken);
    expect((await pay(a.id, 1000, "CASH", shiftCashierToken)).body.data.change).toBe("200");
    const b = await billFor([{ menuItemId: item1200, quantity: 1 }], shiftCashierToken);
    expect((await pay(b.id, 1500, "CASH", shiftCashierToken)).body.data.change).toBe("300");

    // Drawer: 1,000 float + 1,000 + 1,500 handed over − 200 − 300 change = 3,000.
    // Counting the tendered 3,500 as "expected" would have shown 500 missing.
    const wrong = await request(app)
      .get(`/api/v1/shifts/${shiftId}/balance?cashCounted=3500`)
      .set("Authorization", `Bearer ${shiftCashierToken}`);
    const wrongCash = wrong.body.data.reconciliation.find((r: { key: string }) => r.key === "CASH");
    expect(wrong.body.data.expectedCash).toBe("3000.00");
    expect(wrongCash).toMatchObject({ expected: "3000.00", actual: "3500.00", difference: "500.00", isBalanced: false });
    expect(wrongCash.transactions.map((t: { expected: string }) => t.expected)).toEqual(["800.00", "1200.00"]);

    const right = await request(app)
      .get(`/api/v1/shifts/${shiftId}/balance?cashCounted=3000`)
      .set("Authorization", `Bearer ${shiftCashierToken}`);
    expect(right.body.data.canCloseOrPrint).toBe(true);

    const closed = await request(app)
      .post(`/api/v1/shifts/${shiftId}/close`)
      .set("Authorization", `Bearer ${shiftCashierToken}`)
      .send({ cashCounted: 3000 });
    expect(closed.status).toBe(200);

    const report = await request(app)
      .get(`/api/v1/shifts/${shiftId}/report`)
      .set("Authorization", `Bearer ${shiftCashierToken}`);
    expect(report.body.data).toMatchObject({
      status: "BALANCED",
      cashSales: "2000.00",
      totalSales: "2000.00",
      openDiscrepanciesCount: 0,
    });
    expect(Number(report.body.data.shift.cashDifference)).toBe(0);
    expect(report.body.data.reconciliation.find((r: { key: string }) => r.key === "CASH")).toMatchObject({
      expected: "3000.00",
      actual: "3000.00",
      difference: "0.00",
    });
  });

  it("business-day close totals for this file's window are the net figures — never the tendered ones", async () => {
    // Cash handed over in this file: 800 + 1000 + (500 + 1000) + 1000 + (1000 + 1500) = 6,800.
    // Cash actually received:        800 +  800 + (500 +  500) +  800 + ( 800 + 1200) = 5,400, less the 800 refund.
    const totals = await moneyReceivedByMethod({ gte: fileStart });
    expect(totals.CASH.received).toBe(5400);
    expect(totals.CASH.refunded).toBe(800);
    expect(totals.CASH.net).toBe(4600);
    expect(totals.MPESA.net).toBe(1800); // 800 + 1000, never any change
    expect(totals.CARD.net).toBe(0);
    expect(totals.total.net).toBe(6400);
  });
});
