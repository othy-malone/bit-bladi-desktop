import { afterAll, beforeAll, describe, expect, it } from "vitest";
import bcrypt from "bcryptjs";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { ensureDefaultCategories } from "../src/services/expenseService.js";

const app = createApp();

const WAITER = { email: "fin-waiter@bitbladi.dev", pin: "1501" };
const CASHIER = { email: "fin-cashier@bitbladi.dev", pin: "1502" };
const MANAGER = { email: "fin-manager@bitbladi.dev", pin: "1503" };
const OWNER = { email: "fin-owner@bitbladi.dev", pin: "1504" };

let waiterToken: string;
let cashierToken: string;
let managerToken: string;
let ownerToken: string;
let electricityCategoryId: string;

beforeAll(async () => {
  const waiterPinHash = await bcrypt.hash(WAITER.pin, 10);
  const cashierPinHash = await bcrypt.hash(CASHIER.pin, 10);
  const managerPinHash = await bcrypt.hash(MANAGER.pin, 10);
  const ownerPinHash = await bcrypt.hash(OWNER.pin, 10);
  await prisma.user.create({ data: { name: "Fin Waiter", email: WAITER.email, pinHash: waiterPinHash, role: "WAITER" } });
  await prisma.user.create({ data: { name: "Fin Cashier", email: CASHIER.email, pinHash: cashierPinHash, role: "CASHIER" } });
  await prisma.user.create({ data: { name: "Fin Manager", email: MANAGER.email, pinHash: managerPinHash, role: "MANAGER" } });
  await prisma.user.create({ data: { name: "Fin Owner", email: OWNER.email, pinHash: ownerPinHash, role: "OWNER" } });

  await ensureDefaultCategories();
  const electricity = await prisma.expenseCategory.findUniqueOrThrow({ where: { name: "Electricity" } });
  electricityCategoryId = electricity.id;

  // Self-sufficient regardless of which order test files run in (§ same
  // convention as manager.test.ts's beforeAll) — order creation needs these
  // counters/payment methods to already exist.
  await prisma.counter.upsert({ where: { key: "order_number" }, update: {}, create: { key: "order_number", value: 50000 } });
  await prisma.counter.upsert({ where: { key: "receipt_number" }, update: {}, create: { key: "receipt_number", value: 70000 } });
  await prisma.counter.upsert({ where: { key: "bill_number" }, update: {}, create: { key: "bill_number", value: 0 } });
  for (const [code, label] of [
    ["CASH", "Cash"],
    ["MPESA", "M-Pesa"],
    ["CARD", "Card"],
  ] as const) {
    await prisma.paymentMethod.upsert({ where: { code }, update: {}, create: { code, label } });
  }

  waiterToken = (await request(app).post("/api/v1/auth/login").send(WAITER)).body.data.accessToken;
  cashierToken = (await request(app).post("/api/v1/auth/login").send(CASHIER)).body.data.accessToken;
  managerToken = (await request(app).post("/api/v1/auth/login").send(MANAGER)).body.data.accessToken;
  ownerToken = (await request(app).post("/api/v1/auth/login").send(OWNER)).body.data.accessToken;
}, 30_000);

afterAll(async () => {
  await prisma.$disconnect();
});

describe("Expense categories", () => {
  it("seeds the 11 default categories, idempotently", async () => {
    const names = (await prisma.expenseCategory.findMany({ where: { isDefault: true } })).map((c) => c.name);
    for (const expected of [
      "Electricity",
      "Water",
      "Gas",
      "Transport",
      "Supplies",
      "Cleaning",
      "Repairs",
      "Staff Advance",
      "Supplier Payment",
      "Rent",
      "Other",
    ]) {
      expect(names).toContain(expected);
    }
  });

  it("rejects a waiter and a cashier from listing categories", async () => {
    const asWaiter = await request(app).get("/api/v1/expenses/categories").set("Authorization", `Bearer ${waiterToken}`);
    const asCashier = await request(app).get("/api/v1/expenses/categories").set("Authorization", `Bearer ${cashierToken}`);
    expect(asWaiter.status).toBe(403);
    expect(asCashier.status).toBe(403);
  });

  it("lets a manager create a custom category", async () => {
    const res = await request(app)
      .post("/api/v1/expenses/categories")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ name: "Fin Test Custom Category" });
    expect(res.status).toBe(201);
    expect(res.body.data.isDefault).toBe(false);
  });
});

describe("Expenses", () => {
  it("rejects a waiter and a cashier from recording an expense", async () => {
    const body = { amount: 1000, categoryId: electricityCategoryId, description: "Daily power expense", paymentMethod: "CASH" };
    const asWaiter = await request(app).post("/api/v1/expenses").set("Authorization", `Bearer ${waiterToken}`).send(body);
    const asCashier = await request(app).post("/api/v1/expenses").set("Authorization", `Bearer ${cashierToken}`).send(body);
    expect(asWaiter.status).toBe(403);
    expect(asCashier.status).toBe(403);
  });

  it("lets a manager record, edit, and void an expense — each step audited", async () => {
    const create = await request(app)
      .post("/api/v1/expenses")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({
        amount: 1000,
        categoryId: electricityCategoryId,
        description: "Daily power expense",
        paymentMethod: "CASH",
      });
    expect(create.status).toBe(201);
    expect(create.body.data.amount).toBe("1000");
    expect(create.body.data.categoryName).toBe("Electricity");
    expect(create.body.data.recordedByName).toBe("Fin Manager");
    const expenseId = create.body.data.id;

    const edit = await request(app)
      .patch(`/api/v1/expenses/${expenseId}`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ amount: 1200, note: "Corrected — meter reading was higher than first entered" });
    expect(edit.status).toBe(200);
    expect(edit.body.data.amount).toBe("1200");

    const voidRes = await request(app)
      .post(`/api/v1/expenses/${expenseId}/void`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ reason: "Duplicate entry" });
    expect(voidRes.status).toBe(200);
    expect(voidRes.body.data.voidedAt).not.toBeNull();
    expect(voidRes.body.data.voidReason).toBe("Duplicate entry");

    const auditActions = (
      await prisma.auditLog.findMany({ where: { entityType: "Expense", entityId: expenseId }, orderBy: { createdAt: "asc" } })
    ).map((row) => row.action);
    expect(auditActions).toEqual(["EXPENSE_RECORDED", "EXPENSE_EDITED", "EXPENSE_VOIDED"]);

    // Voided expenses are excluded from listings by default filtering logic in the dashboard,
    // but the record itself must still exist — never a hard delete (§10).
    const stillExists = await prisma.expense.findUnique({ where: { id: expenseId } });
    expect(stillExists).not.toBeNull();
  });

  it("rejects editing an already-voided expense", async () => {
    const create = await request(app)
      .post("/api/v1/expenses")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ amount: 500, categoryId: electricityCategoryId, description: "To be voided", paymentMethod: "CASH" });
    const expenseId = create.body.data.id;
    await request(app)
      .post(`/api/v1/expenses/${expenseId}/void`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ reason: "Mistake" });

    const editAttempt = await request(app)
      .patch(`/api/v1/expenses/${expenseId}`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ amount: 999 });
    expect(editAttempt.status).toBe(409);
  });
});

describe("Cash withdrawals", () => {
  it("rejects a waiter and a cashier from recording a withdrawal", async () => {
    const body = { amount: 10000, reason: "Supplier payment" };
    const asWaiter = await request(app).post("/api/v1/cash-withdrawals").set("Authorization", `Bearer ${waiterToken}`).send(body);
    const asCashier = await request(app).post("/api/v1/cash-withdrawals").set("Authorization", `Bearer ${cashierToken}`).send(body);
    expect(asWaiter.status).toBe(403);
    expect(asCashier.status).toBe(403);
  });

  it("lets a manager record and void a withdrawal — never a silent cash reduction", async () => {
    const create = await request(app)
      .post("/api/v1/cash-withdrawals")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ amount: 10000, paymentMethod: "CASH", reason: "Supplier payment" });
    expect(create.status).toBe(201);
    expect(create.body.data.amount).toBe("10000");
    expect(create.body.data.paymentMethod).toBe("CASH");
    const withdrawalId = create.body.data.id;

    const voidRes = await request(app)
      .post(`/api/v1/cash-withdrawals/${withdrawalId}/void`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ reason: "Entered twice by mistake" });
    expect(voidRes.status).toBe(200);
    expect(voidRes.body.data.voidedAt).not.toBeNull();

    const auditActions = (
      await prisma.auditLog.findMany({
        where: { entityType: "CashWithdrawal", entityId: withdrawalId },
        orderBy: { createdAt: "asc" },
      })
    ).map((row) => row.action);
    expect(auditActions).toEqual(["CASH_WITHDRAWAL_RECORDED", "CASH_WITHDRAWAL_VOIDED"]);
  });

  it("requires a payment method — no silent default to Cash", async () => {
    const res = await request(app)
      .post("/api/v1/cash-withdrawals")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ amount: 500, reason: "Missing payment method" });
    expect(res.status).toBe(400);
  });

  it("can be taken from any of the 3 balances — Cash, M-Pesa, or Card", async () => {
    for (const paymentMethod of ["CASH", "MPESA", "CARD"] as const) {
      const res = await request(app)
        .post("/api/v1/cash-withdrawals")
        .set("Authorization", `Bearer ${managerToken}`)
        .send({ amount: 100, paymentMethod, reason: `Taken from ${paymentMethod}` });
      expect(res.status).toBe(201);
      expect(res.body.data.paymentMethod).toBe(paymentMethod);
    }
  });
});

describe("Financial analytics — permissions", () => {
  it("rejects a waiter and a cashier from viewing sales/expense analytics", async () => {
    for (const token of [waiterToken, cashierToken]) {
      const sales = await request(app).get("/api/v1/finance/sales-analytics?period=DAILY").set("Authorization", `Bearer ${token}`);
      const expenses = await request(app)
        .get("/api/v1/finance/expense-analytics?period=DAILY")
        .set("Authorization", `Bearer ${token}`);
      expect(sales.status).toBe(403);
      expect(expenses.status).toBe(403);
    }
  });

  it("rejects an invalid period", async () => {
    const res = await request(app)
      .get("/api/v1/finance/sales-analytics?period=NOT_A_PERIOD")
      .set("Authorization", `Bearer ${managerToken}`);
    expect(res.status).toBe(400);
  });

  it("returns a 24-bucket series for DAILY and a 12-bucket series for YEARLY", async () => {
    const daily = await request(app)
      .get("/api/v1/finance/sales-analytics?period=DAILY")
      .set("Authorization", `Bearer ${managerToken}`);
    expect(daily.status).toBe(200);
    expect(daily.body.data.series).toHaveLength(24);

    const yearly = await request(app)
      .get("/api/v1/finance/sales-analytics?period=YEARLY")
      .set("Authorization", `Bearer ${managerToken}`);
    expect(yearly.body.data.series).toHaveLength(12);
  });
});

describe("Cash balance and business-day close math", () => {
  it("computes expectedCash = openingCash + cashSales - cashExpenses - cashWithdrawals, then freezes it (with the difference) at close", async () => {
    // Deterministic business-day state regardless of what other test files left open (§ same convention as manager.test.ts).
    await prisma.businessDay.updateMany({ where: { isClosed: false }, data: { isClosed: true, closedAt: new Date() } });

    const openRes = await request(app)
      .post("/api/v1/business-days/open")
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ openingCash: 10000 });
    expect(openRes.status).toBe(201);
    expect(openRes.body.data.openingCash).toBe("10000");

    const table = await prisma.restaurantTable.create({ data: { number: "FIN-CASH-01", capacity: 2 } });
    const category = await prisma.category.create({ data: { name: "Fin Test Menu Category" } });
    const menuItem = await prisma.menuItem.create({ data: { categoryId: category.id, name: "Fin Test Dish", price: 30000 } });

    const order = (
      await request(app)
        .post("/api/v1/orders")
        .set("Authorization", `Bearer ${waiterToken}`)
        .send({ tableId: table.id, items: [{ menuItemId: menuItem.id, quantity: 1 }] })
    ).body.data.order;
    expect(order).toBeTruthy();

    const bill = (
      await request(app).post("/api/v1/bills").set("Authorization", `Bearer ${managerToken}`).send({ tableId: table.id })
    ).body.data.bill;
    await request(app).post(`/api/v1/tables/${table.id}/bill/print`).set("Authorization", `Bearer ${waiterToken}`);
    await request(app)
      .post("/api/v1/payments")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ billId: bill.id, amount: 30000, methodCode: "CASH" });

    await request(app)
      .post("/api/v1/expenses")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ amount: 4000, categoryId: electricityCategoryId, description: "Daily power expense", paymentMethod: "CASH" });
    // A non-cash expense must NOT affect the cash balance.
    await request(app)
      .post("/api/v1/expenses")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ amount: 2000, categoryId: electricityCategoryId, description: "Paid by card", paymentMethod: "CARD" });

    await request(app)
      .post("/api/v1/cash-withdrawals")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ amount: 10000, paymentMethod: "CASH", reason: "Supplier payment" });
    // A withdrawal taken from a non-cash balance must NOT affect the physical cash balance either.
    await request(app)
      .post("/api/v1/cash-withdrawals")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ amount: 3000, paymentMethod: "MPESA", reason: "Taken from M-Pesa float" });

    // Expected: 10000 (opening) + 30000 (cash sale) - 4000 (cash expense) - 10000 (cash withdrawal) = 26000
    const balance = await request(app).get("/api/v1/business-days/cash-balance").set("Authorization", `Bearer ${managerToken}`);
    expect(balance.status).toBe(200);
    expect(balance.body.data.openingCash).toBe("10000.00");
    expect(balance.body.data.cashSales).toBe("30000.00");
    expect(balance.body.data.cashExpenses).toBe("4000.00");
    expect(balance.body.data.cashWithdrawals).toBe("10000.00");
    expect(balance.body.data.expectedCash).toBe("26000.00");
    expect(balance.body.data.actualCashCounted).toBeNull();

    const close = await request(app)
      .post("/api/v1/business-days/close")
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ actualCashCounted: 25500 });
    expect(close.status).toBe(200);
    expect(close.body.data.expectedCash).toBe("26000");
    expect(close.body.data.actualCashCounted).toBe("25500");
    expect(close.body.data.cashDifference).toBe("-500");
  });
});

describe("Remaining Business Earnings", () => {
  /**
   * DAILY-period sales-analytics aggregates the whole calendar day, which
   * other test files also write real orders/expenses into (same shared
   * test.db, same day) — so this asserts by DELTA rather than an absolute
   * figure, which is immune to that cross-file activity and also directly
   * proves the "must update immediately" requirement.
   */
  async function remainingEarningsToday(): Promise<number> {
    const res = await request(app)
      .get("/api/v1/finance/sales-analytics?period=DAILY")
      .set("Authorization", `Bearer ${managerToken}`);
    expect(res.status).toBe(200);
    // Internal consistency: remainingEarnings must always equal netSales − expenses − cashWithdrawals.
    const expected = Number(res.body.data.netSales) - Number(res.body.data.expenses) - Number(res.body.data.cashWithdrawals);
    expect(Number(res.body.data.remainingEarnings)).toBeCloseTo(expected, 2);
    return Number(res.body.data.remainingEarnings);
  }

  it("drops immediately by the exact amount when an expense is recorded, then again for a withdrawal", async () => {
    const before = await remainingEarningsToday();

    const expense = await request(app)
      .post("/api/v1/expenses")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ amount: 750, categoryId: electricityCategoryId, description: "Remaining-earnings test expense", paymentMethod: "CASH" });
    expect(expense.status).toBe(201);

    const afterExpense = await remainingEarningsToday();
    expect(afterExpense).toBeCloseTo(before - 750, 2);

    const withdrawal = await request(app)
      .post("/api/v1/cash-withdrawals")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ amount: 1250, paymentMethod: "CASH", reason: "Remaining-earnings test withdrawal" });
    expect(withdrawal.status).toBe(201);

    const afterWithdrawal = await remainingEarningsToday();
    expect(afterWithdrawal).toBeCloseTo(before - 750 - 1250, 2);

    // Voiding a withdrawal must restore the earnings it had reduced — a void is a correction, not a second transaction.
    const voidRes = await request(app)
      .post(`/api/v1/cash-withdrawals/${withdrawal.body.data.id}/void`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ reason: "Test cleanup" });
    expect(voidRes.status).toBe(200);

    const afterVoid = await remainingEarningsToday();
    expect(afterVoid).toBeCloseTo(before - 750, 2);
  });
});

describe("Payment Balances", () => {
  async function getBalances() {
    const res = await request(app).get("/api/v1/finance/payment-balances").set("Authorization", `Bearer ${managerToken}`);
    expect(res.status).toBe(200);
    // Internal consistency: Total Revenue is every completed payment —
    // cash + mpesa + card + paid online (§ Total Revenue, 2026-09-19; it
    // used to stop at the three drawer rails, which left Paid Online out and
    // understated revenue by exactly that figure).
    const sum =
      Number(res.body.data.cash) +
      Number(res.body.data.mpesa) +
      Number(res.body.data.card) +
      Number(res.body.data.onlinePaid);
    expect(Number(res.body.data.total)).toBeCloseTo(sum, 2);
    return {
      cash: Number(res.body.data.cash),
      mpesa: Number(res.body.data.mpesa),
      card: Number(res.body.data.card),
      onlinePaid: Number(res.body.data.onlinePaid),
      total: Number(res.body.data.total),
    };
  }

  it("rejects a waiter and a cashier from viewing payment balances", async () => {
    for (const token of [waiterToken, cashierToken]) {
      const res = await request(app).get("/api/v1/finance/payment-balances").set("Authorization", `Bearer ${token}`);
      expect(res.status).toBe(403);
    }
  });

  it("a Cash sale increases Cash only; a Card expense decreases Card only; a Cash withdrawal decreases Cash only", async () => {
    const before = await getBalances();

    const table = await prisma.restaurantTable.create({ data: { number: "FIN-BAL-01", capacity: 2 } });
    const category = await prisma.category.create({ data: { name: "Fin Balance Test Category" } });
    const menuItem = await prisma.menuItem.create({ data: { categoryId: category.id, name: "Fin Balance Test Dish", price: 6900 } });

    // Ensure a business day is open — earlier describe blocks may have left one closed.
    let day = await prisma.businessDay.findFirst({ where: { isClosed: false } });
    if (!day) {
      const opened = await request(app).post("/api/v1/business-days/open").set("Authorization", `Bearer ${ownerToken}`).send({});
      day = await prisma.businessDay.findUniqueOrThrow({ where: { id: opened.body.data.id } });
    }

    const order = (
      await request(app)
        .post("/api/v1/orders")
        .set("Authorization", `Bearer ${waiterToken}`)
        .send({ tableId: table.id, items: [{ menuItemId: menuItem.id, quantity: 1 }] })
    ).body.data.order;
    expect(order).toBeTruthy();

    const bill = (
      await request(app).post("/api/v1/bills").set("Authorization", `Bearer ${managerToken}`).send({ tableId: table.id })
    ).body.data.bill;
    await request(app).post(`/api/v1/tables/${table.id}/bill/print`).set("Authorization", `Bearer ${waiterToken}`);
    const pay = await request(app)
      .post("/api/v1/payments")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ billId: bill.id, amount: 6900, methodCode: "CASH" });
    expect(pay.status).toBe(201);

    const afterSale = await getBalances();
    expect(afterSale.cash).toBeCloseTo(before.cash + 6900, 2);
    expect(afterSale.mpesa).toBeCloseTo(before.mpesa, 2);
    expect(afterSale.card).toBeCloseTo(before.card, 2);

    const expense = await request(app)
      .post("/api/v1/expenses")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ amount: 2000, categoryId: electricityCategoryId, description: "Card-paid supplies", paymentMethod: "CARD" });
    expect(expense.status).toBe(201);

    const afterExpense = await getBalances();
    expect(afterExpense.cash).toBeCloseTo(afterSale.cash, 2);
    expect(afterExpense.card).toBeCloseTo(afterSale.card - 2000, 2);

    const withdrawal = await request(app)
      .post("/api/v1/cash-withdrawals")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ amount: 1500, paymentMethod: "CASH", reason: "Owner took cash home" });
    expect(withdrawal.status).toBe(201);

    const afterWithdrawal = await getBalances();
    expect(afterWithdrawal.cash).toBeCloseTo(afterExpense.cash - 1500, 2);
    expect(afterWithdrawal.card).toBeCloseTo(afterExpense.card, 2);
    expect(afterWithdrawal.mpesa).toBeCloseTo(before.mpesa, 2);
  });
});
