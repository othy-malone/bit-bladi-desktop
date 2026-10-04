import { afterAll, beforeAll, describe, expect, it } from "vitest";
import bcrypt from "bcryptjs";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { ensureDefaultCategories } from "../src/services/expenseService.js";

/**
 * Date-specific sales analytics (the Dashboard's sales date picker and the
 * Today/Week/Month/Year views). Sales are made through the real API, then
 * moved to fixed dates in March 2025 that no other test file writes to, so
 * every figure below is exact even though the test database is shared.
 *
 * Nairobi is UTC+3 all year. The server pins TZ to Africa/Nairobi
 * (lib/env.ts), so `nairobi("2025-03-10T23:30")` is 20:30 UTC.
 */
const app = createApp();
const nairobi = (local: string) => new Date(`${local}:00.000+03:00`);

const WAITER = { email: "sa-waiter@bitbladi.dev", pin: "8461" };
const MANAGER = { email: "sa-manager@bitbladi.dev", pin: "8463" };
const OWNER = { email: "sa-owner@bitbladi.dev", pin: "8464" };

let waiterToken: string;
let managerToken: string;
let ownerToken: string;
let categoryId: string;
let expenseCategoryId: string;
let tableCounter = 0;
let referenceCounter = 0;

async function ensureOpenBusinessDay() {
  if (await prisma.businessDay.findFirst({ where: { isClosed: false } })) return;
  const opened = await request(app).post("/api/v1/business-days/open").set("Authorization", `Bearer ${ownerToken}`).send({});
  expect(opened.status).toBe(201);
}

type Tender = { method: "CASH" | "MPESA" | "CARD"; amount: number };

/**
 * One table's order for `quantity` × a new dish at `price`, billed and paid
 * with `tenders`, then moved in time: the order to `orderedAt`, its payments
 * to `paidAt`. With no tenders the order is left unpaid.
 */
async function makeSale(opts: { dish: string; price: number; quantity: number; tenders: Tender[]; orderedAt?: Date; paidAt?: Date }) {
  await ensureOpenBusinessDay();
  tableCounter += 1;
  const table = await prisma.restaurantTable.create({ data: { number: `SA-${Date.now()}-${tableCounter}`, capacity: 2 } });
  const menuItem = await prisma.menuItem.create({ data: { categoryId, name: opts.dish, price: opts.price } });

  const orderRes = await request(app)
    .post("/api/v1/orders")
    .set("Authorization", `Bearer ${waiterToken}`)
    .send({ tableId: table.id, items: [{ menuItemId: menuItem.id, quantity: opts.quantity }] });
  expect(orderRes.status).toBe(201);
  const order = orderRes.body.data.order;

  if (opts.tenders.length > 0) {
    const bill = (await request(app).post("/api/v1/bills").set("Authorization", `Bearer ${managerToken}`).send({ tableId: table.id }))
      .body.data.bill;
    await request(app).post(`/api/v1/tables/${table.id}/bill/print`).set("Authorization", `Bearer ${waiterToken}`);
    for (const tender of opts.tenders) {
      referenceCounter += 1;
      const extra = tender.method === "MPESA" ? { channel: "M-Pesa Paybill", reference: `SA${Date.now()}${referenceCounter}` } : {};
      const pay = await request(app)
        .post("/api/v1/payments")
        .set("Authorization", `Bearer ${managerToken}`)
        .send({ billId: bill.id, amount: tender.amount, methodCode: tender.method, ...extra });
      expect(pay.status).toBe(201);
    }
    if (opts.paidAt) await prisma.payment.updateMany({ where: { billId: bill.id }, data: { createdAt: opts.paidAt } });
  }
  if (opts.orderedAt) await prisma.order.update({ where: { id: order.id }, data: { createdAt: opts.orderedAt } });
  return order.id as string;
}

async function analytics(query: string) {
  const res = await request(app).get(`/api/v1/finance/sales-analytics?${query}`).set("Authorization", `Bearer ${managerToken}`);
  expect(res.status).toBe(200);
  return res.body.data;
}

const breakdown = (data: { paymentBreakdown: { methodCode: string; amount: string }[] }) =>
  Object.fromEntries(data.paymentBreakdown.map((row) => [row.methodCode, row.amount]));
const seriesValue = (data: { series: { label: string; gross: string }[] }, label: string) =>
  data.series.find((point) => point.label === label)?.gross;

beforeAll(async () => {
  for (const [user, role, name] of [
    [WAITER, "WAITER", "SA Waiter"],
    [MANAGER, "MANAGER", "SA Manager"],
    [OWNER, "OWNER", "SA Owner"],
  ] as const) {
    await prisma.user.create({ data: { name, email: user.email, pinHash: await bcrypt.hash(user.pin, 10), role } });
  }
  await prisma.counter.upsert({ where: { key: "order_number" }, update: {}, create: { key: "order_number", value: 60000 } });
  await prisma.counter.upsert({ where: { key: "receipt_number" }, update: {}, create: { key: "receipt_number", value: 80000 } });
  await prisma.counter.upsert({ where: { key: "bill_number" }, update: {}, create: { key: "bill_number", value: 0 } });
  for (const [code, label] of [
    ["CASH", "Cash"],
    ["MPESA", "M-Pesa"],
    ["CARD", "Card"],
  ] as const) {
    await prisma.paymentMethod.upsert({ where: { code }, update: {}, create: { code, label } });
  }
  await ensureDefaultCategories();
  expenseCategoryId = (await prisma.expenseCategory.findUniqueOrThrow({ where: { name: "Electricity" } })).id;
  categoryId = (await prisma.category.create({ data: { name: "SA Test Category" } })).id;

  waiterToken = (await request(app).post("/api/v1/auth/login").send(WAITER)).body.data.accessToken;
  managerToken = (await request(app).post("/api/v1/auth/login").send(MANAGER)).body.data.accessToken;
  ownerToken = (await request(app).post("/api/v1/auth/login").send(OWNER)).body.data.accessToken;

  // Monday 10 March 2025.
  await makeSale({ dish: "SA Chicken", price: 500, quantity: 2, tenders: [{ method: "CASH", amount: 1000 }], orderedAt: nairobi("2025-03-10T09:40"), paidAt: nairobi("2025-03-10T10:05") });
  // Late at night: 23:30 in Nairobi is 20:30 UTC — still 10 March.
  await makeSale({ dish: "SA Chips", price: 200, quantity: 3, tenders: [{ method: "MPESA", amount: 600 }], orderedAt: nairobi("2025-03-10T23:10"), paidAt: nairobi("2025-03-10T23:30") });
  // Ordered at 23:50 on the 10th, paid at 00:15 on the 11th: a sale of the 11th (when it was paid).
  await makeSale({ dish: "SA Fresh Juice", price: 450, quantity: 1, tenders: [{ method: "CARD", amount: 450 }], orderedAt: nairobi("2025-03-10T23:50"), paidAt: nairobi("2025-03-11T00:15") });
  // One bill paid in two parts on the 11th: one sale, two transactions.
  await makeSale({ dish: "SA Platter", price: 1000, quantity: 1, tenders: [{ method: "CASH", amount: 400 }, { method: "MPESA", amount: 600 }], orderedAt: nairobi("2025-03-11T12:00"), paidAt: nairobi("2025-03-11T12:30") });
  // Ordered on the 10th and never paid: not a sale.
  const unpaidOrderId = await makeSale({ dish: "SA Unpaid Steak", price: 9000, quantity: 1, tenders: [], orderedAt: nairobi("2025-03-10T13:00") });

  // KES 500 of expenses on the 10th, none on the 11th.
  const expense = await request(app)
    .post("/api/v1/expenses")
    .set("Authorization", `Bearer ${managerToken}`)
    .send({ amount: 500, categoryId: expenseCategoryId, description: "SA power bill", paymentMethod: "CASH" });
  expect(expense.status).toBe(201);
  await prisma.expense.update({ where: { id: expense.body.data.id }, data: { createdAt: nairobi("2025-03-10T15:00") } });

  // A cancellation request on the 10th (rejected, so the order itself is untouched).
  const waiterUser = await prisma.user.findUniqueOrThrow({ where: { email: WAITER.email } });
  await prisma.cancellationRequest.create({
    data: {
      orderId: unpaidOrderId,
      requestedById: waiterUser.id,
      reason: "SA customer changed mind",
      status: "REJECTED",
      previousStatus: "SUBMITTED",
      createdAt: nairobi("2025-03-10T13:20"),
    },
  });
}, 120_000);

afterAll(async () => {
  await prisma.$disconnect();
});

describe("Sales analytics for an exact date", () => {
  it("shows only 10 March 2025's paid sales when that date is selected", async () => {
    const day = await analytics("period=DAILY&date=2025-03-10");
    expect(day.startDate).toBe("2025-03-10");
    expect(day.rangeLabel).toBe("10 March 2025");
    // Chicken 1,000 + late-night Chips 600. Not the unpaid 9,000, not the juice paid after midnight.
    expect(day.grossSales).toBe("1600.00");
    expect(day.netSales).toBe("1600.00");
    expect(day.transactions).toBe(2);
    expect(day.averageTransaction).toBe("800.00");
    expect(day.expenses).toBe("500.00");
  });

  it("shows different totals for 11 March 2025", async () => {
    const day = await analytics("period=DAILY&date=2025-03-11");
    expect(day.rangeLabel).toBe("11 March 2025");
    // Juice 450 (paid 00:15) + the split-paid platter 1,000, counted once.
    expect(day.grossSales).toBe("1450.00");
    expect(day.transactions).toBe(3);
    expect(day.expenses).toBe("0.00");
  });

  it("files a 23:30 Nairobi sale under its own date and a 00:15 payment under the next, not by UTC", async () => {
    const tenth = await analytics("period=DAILY&date=2025-03-10");
    expect(seriesValue(tenth, "23:00")).toBe("600.00");
    expect(seriesValue(tenth, "10:00")).toBe("1000.00");
    const eleventh = await analytics("period=DAILY&date=2025-03-11");
    expect(seriesValue(eleventh, "00:00")).toBe("450.00");
    // Every hour is present, empty ones as 0.
    expect(eleventh.series).toHaveLength(24);
    expect(seriesValue(eleventh, "05:00")).toBe("0.00");
  });

  it("gives a date-specific payment breakdown", async () => {
    expect(breakdown(await analytics("period=DAILY&date=2025-03-10"))).toEqual({ CASH: "1000.00", MPESA: "600.00" });
    expect(breakdown(await analytics("period=DAILY&date=2025-03-11"))).toEqual({ CASH: "400.00", MPESA: "600.00", CARD: "450.00" });
  });

  it("gives date-specific top-selling items", async () => {
    const tenth = (await analytics("period=DAILY&date=2025-03-10")).topSellingItems;
    expect(tenth.map((i: { name: string; quantity: number }) => [i.name, i.quantity])).toEqual([
      ["SA Chips", 3],
      ["SA Chicken", 2],
    ]);
    const eleventh = (await analytics("period=DAILY&date=2025-03-11")).topSellingItems;
    expect(eleventh.map((i: { name: string }) => i.name).sort()).toEqual(["SA Fresh Juice", "SA Platter"]);
  });

  it("gives date-specific expense analytics", async () => {
    const get = (date: string) =>
      request(app).get(`/api/v1/finance/expense-analytics?period=DAILY&date=${date}`).set("Authorization", `Bearer ${managerToken}`);
    expect((await get("2025-03-10")).body.data.totalExpenses).toBe("500.00");
    expect((await get("2025-03-11")).body.data.totalExpenses).toBe("0.00");
  });

  it("shows nothing on a date with no sales", async () => {
    const day = await analytics("period=DAILY&date=2025-03-09");
    expect(day.grossSales).toBe("0.00");
    expect(day.transactions).toBe(0);
    expect(day.paymentBreakdown).toEqual([]);
    expect(day.topSellingItems).toEqual([]);
  });

  it("rejects a date that isn't a real calendar date", async () => {
    for (const bad of ["2025-02-30", "10-03-2025", "yesterday"]) {
      const res = await request(app)
        .get(`/api/v1/finance/sales-analytics?period=DAILY&date=${bad}`)
        .set("Authorization", `Bearer ${managerToken}`);
      expect(res.status).toBe(400);
    }
  });
});

describe("Week, month and year group by actual calendar date", () => {
  it("Week: one bar per date, labelled with the exact date, empty dates as 0", async () => {
    const week = await analytics("period=WEEKLY&date=2025-03-12");
    expect(week.rangeLabel).toBe("10 Mar 2025 – 16 Mar 2025");
    expect(week.series.map((p: { label: string }) => p.label)).toEqual([
      "Mon 10 Mar 2025",
      "Tue 11 Mar 2025",
      "Wed 12 Mar 2025",
      "Thu 13 Mar 2025",
      "Fri 14 Mar 2025",
      "Sat 15 Mar 2025",
      "Sun 16 Mar 2025",
    ]);
    expect(week.series.map((p: { gross: string }) => p.gross)).toEqual(["1600.00", "1450.00", "0.00", "0.00", "0.00", "0.00", "0.00"]);
    expect(week.grossSales).toBe("3050.00");
  });

  it("Month: every date of the month", async () => {
    const month = await analytics("period=MONTHLY&date=2025-03-20");
    expect(month.rangeLabel).toBe("March 2025");
    expect(month.series).toHaveLength(31);
    expect(month.series[0].label).toBe("01 Mar 2025");
    expect(seriesValue(month, "10 Mar 2025")).toBe("1600.00");
    expect(seriesValue(month, "11 Mar 2025")).toBe("1450.00");
    expect(seriesValue(month, "12 Mar 2025")).toBe("0.00");
  });

  it("Year: one bar per month", async () => {
    const year = await analytics("period=YEARLY&date=2025-07-01");
    expect(year.series.map((p: { label: string }) => p.label)).toEqual([
      "Jan 2025", "Feb 2025", "Mar 2025", "Apr 2025", "May 2025", "Jun 2025",
      "Jul 2025", "Aug 2025", "Sep 2025", "Oct 2025", "Nov 2025", "Dec 2025",
    ]);
    expect(seriesValue(year, "Mar 2025")).toBe("3050.00");
    expect(seriesValue(year, "Feb 2025")).toBe("0.00");
  });

  it("counts each sale once, whatever the view", async () => {
    const [d10, d11, week, month, year] = await Promise.all([
      analytics("period=DAILY&date=2025-03-10"),
      analytics("period=DAILY&date=2025-03-11"),
      analytics("period=WEEKLY&date=2025-03-10"),
      analytics("period=MONTHLY&date=2025-03-10"),
      analytics("period=YEARLY&date=2025-03-10"),
    ]);
    const days = Number(d10.grossSales) + Number(d11.grossSales);
    expect(Number(week.grossSales)).toBe(days);
    expect(Number(month.grossSales)).toBe(days);
    expect(Number(year.grossSales)).toBe(days);
    expect(week.transactions).toBe(d10.transactions + d11.transactions);
  });
});

describe("Today", () => {
  it("is today's calendar date, and a sale paid now shows up on the next refresh", async () => {
    const before = await analytics("period=DAILY");
    expect(before.startDate).toBe(before.today);
    // Same as asking for today's date explicitly.
    const explicit = await analytics(`period=DAILY&date=${before.today}`);
    expect(explicit.grossSales).toBe(before.grossSales);

    await makeSale({ dish: "SA Today Special", price: 7, quantity: 99, tenders: [{ method: "CASH", amount: 693 }] });

    const after = await analytics("period=DAILY");
    expect(Number(after.grossSales)).toBeCloseTo(Number(before.grossSales) + 693, 2);
    expect(Number(after.netSales)).toBeCloseTo(Number(before.netSales) + 693, 2);
    expect(after.transactions).toBe(before.transactions + 1);
    expect(Number(breakdown(after).CASH)).toBeCloseTo(Number(breakdown(before).CASH ?? 0) + 693, 2);
    expect(after.topSellingItems.some((i: { name: string }) => i.name === "SA Today Special")).toBe(true);
    // ...and it is not on the historical dates.
    expect((await analytics("period=DAILY&date=2025-03-10")).grossSales).toBe("1600.00");
  });
});

describe("Reports page: every report follows the selected date", () => {
  const report = async (name: string, date?: string) => {
    const res = await request(app)
      .get(`/api/v1/reports/${name}${date ? `?date=${date}` : ""}`)
      .set("Authorization", `Bearer ${managerToken}`);
    expect(res.status).toBe(200);
    return res.body.data;
  };

  it("Product report: only the paid items of the selected date", async () => {
    const tenth = await report("products", "2025-03-10");
    expect(tenth.map((r: { name: string; quantitySold: number; revenue: string }) => [r.name, r.quantitySold, Number(r.revenue)])).toEqual([
      ["SA Chips", 3, 600],
      ["SA Chicken", 2, 1000],
    ]);
    const eleventh = await report("products", "2025-03-11");
    expect(eleventh.map((r: { name: string }) => r.name).sort()).toEqual(["SA Fresh Juice", "SA Platter"]);
    expect(await report("products", "2025-03-09")).toEqual([]);
  });

  it("Staff report: the waiter's sales and the cashier's payments on the selected date", async () => {
    type Row = { name: string; role: string; count: number; totalAmount: string };
    const row = (rows: Row[], name: string, role: string) => rows.find((r) => r.name === name && r.role === role)!;
    const tenth: Row[] = await report("staff", "2025-03-10");
    expect(row(tenth, "SA Waiter", "WAITER").count).toBe(2);
    expect(Number(row(tenth, "SA Waiter", "WAITER").totalAmount)).toBe(1600);
    expect(row(tenth, "SA Manager", "CASHIER").count).toBe(2);
    expect(Number(row(tenth, "SA Manager", "CASHIER").totalAmount)).toBe(1600);
    const eleventh: Row[] = await report("staff", "2025-03-11");
    expect(Number(row(eleventh, "SA Waiter", "WAITER").totalAmount)).toBe(1450);
    expect(row(eleventh, "SA Manager", "CASHIER").count).toBe(3);
  });

  it("Payment report: the selected date's money per method", async () => {
    const asMap = (rows: { methodCode: string; total: string; count: number }[]) =>
      Object.fromEntries(rows.map((r) => [r.methodCode, [Number(r.total), r.count]]));
    expect(asMap(await report("payments", "2025-03-10"))).toEqual({ CASH: [1000, 1], MPESA: [600, 1] });
    expect(asMap(await report("payments", "2025-03-11"))).toEqual({ CASH: [400, 1], MPESA: [600, 1], CARD: [450, 1] });
  });

  it("Cancellation report: requests made on the selected date only", async () => {
    const tenth = await report("cancellations", "2025-03-10");
    expect(tenth.map((r: { reason: string }) => r.reason)).toEqual(["SA customer changed mind"]);
    expect(await report("cancellations", "2025-03-11")).toEqual([]);
  });

  it("Sales by Order Type and Online payments: the selected date only", async () => {
    const types = (rows: { kind: string; orderCount: number; total: string }[]) =>
      Object.fromEntries(rows.map((r) => [r.kind, [r.orderCount, Number(r.total)]]));
    // All four March sales were dine-in; the unpaid order is not a sale.
    expect(types(await report("order-types", "2025-03-10"))).toEqual({ DINE_IN: [2, 1600], ONLINE: [0, 0] });
    expect(types(await report("order-types", "2025-03-11"))).toEqual({ DINE_IN: [2, 1450], ONLINE: [0, 0] });
    const online = await report("online-payments", "2025-03-10");
    expect(online.every((r: { count: number }) => r.count === 0)).toBe(true);
  });

  it("rejects a bad date on the reports too", async () => {
    const res = await request(app).get("/api/v1/reports/products?date=2025-13-01").set("Authorization", `Bearer ${managerToken}`);
    expect(res.status).toBe(400);
  });

  it("keeps today's sale in today's report after looking at other dates", async () => {
    const today = (await analytics("period=DAILY")).today;
    const has = (rows: { name: string }[]) => rows.some((r) => r.name === "SA Today Special");
    expect(has(await report("products", today))).toBe(true);
    expect(has(await report("products", "2025-03-10"))).toBe(false);
    expect(has(await report("products"))).toBe(true);
  });
});
