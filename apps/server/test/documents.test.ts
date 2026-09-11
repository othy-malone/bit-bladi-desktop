import { afterAll, beforeAll, describe, expect, it } from "vitest";
import bcrypt from "bcryptjs";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import type { PrintDocumentDto } from "@bit-bladi/types";

/**
 * RECEIPT / BILL / KOT end to end through the real API — real orders,
 * bills and payments, the spec's TEST 1–10. Previews must be read-only and
 * document numbers permanent.
 */

const app = createApp();

// Distinct PIN range — test.db is shared across files and never reset.
const WAITER = { email: "doc-waiter@bitbladi.dev", pin: "2401" };
const CASHIER = { email: "doc-cashier@bitbladi.dev", pin: "2402" };
const MANAGER = { email: "doc-manager@bitbladi.dev", pin: "2403" };

let waiterToken: string;
let cashierToken: string;
let managerToken: string;
let chicken: string;
let chips: string;
let juice: string;
let tableCounter = 0;

async function login(a: { email: string; pin: string }) {
  const res = await request(app).post("/api/v1/auth/login").send(a);
  return res.body.data.accessToken as string;
}

async function freshTable() {
  tableCounter += 1;
  return (await prisma.restaurantTable.create({ data: { number: `DOC-${tableCounter}`, capacity: 4 } })).id;
}

async function sendOrder(tableId: string, items: { menuItemId: string; quantity: number; notes?: string }[], notes?: string) {
  const res = await request(app).post("/api/v1/orders").set("Authorization", `Bearer ${waiterToken}`).send({ tableId, items, notes });
  expect(res.status).toBe(201);
  return res.body.data.order as { id: string; orderNumber: number; kitchenOrderId: string };
}

async function doc(path: string, token: string) {
  const res = await request(app).get(`/api/v1/documents${path}`).set("Authorization", `Bearer ${token}`);
  expect(res.status, `${path} → ${JSON.stringify(res.body)}`).toBe(200);
  return res.body.data as PrintDocumentDto;
}

const pairValue = (d: PrintDocumentDto, label: string) =>
  (d.rows.find((r) => r.kind === "pair" && r.label === label) as { value: string } | undefined)?.value;
const itemRows = (d: PrintDocumentDto) =>
  d.rows.filter((r) => r.kind === "columns" && !r.header) as { item: string; qty: string; last: string }[];

async function printBill(tableId: string) {
  const res = await request(app).post(`/api/v1/tables/${tableId}/bill/print`).set("Authorization", `Bearer ${waiterToken}`).send({});
  expect(res.status).toBe(200);
}

async function openAndPay(tableId: string, amount: number, extra: Record<string, unknown> = { methodCode: "CASH" }) {
  const bill = (await request(app).post("/api/v1/bills").set("Authorization", `Bearer ${cashierToken}`).send({ tableId })).body.data
    .bill as { id: string; billNumber: number; total: string };
  const pay = await request(app).post("/api/v1/payments").set("Authorization", `Bearer ${cashierToken}`).send({ billId: bill.id, amount, ...extra });
  expect(pay.status).toBe(201);
  return { bill, payment: pay.body.data.payment as { id: string }, receipt: pay.body.data.receipt as { id: string; receiptNumber: number } };
}

async function snapshotCounts() {
  return {
    orders: await prisma.order.count(),
    kots: await prisma.kitchenOrder.count(),
    bills: await prisma.bill.count(),
    payments: await prisma.payment.count(),
    receipts: await prisma.receipt.count(),
    auditLogs: await prisma.auditLog.count(),
    billCounter: (await prisma.counter.findUnique({ where: { key: "bill_number" } }))?.value,
    receiptCounter: (await prisma.counter.findUnique({ where: { key: "receipt_number" } }))?.value,
  };
}

beforeAll(async () => {
  const hash = (pin: string) => bcrypt.hash(pin, 10);
  await prisma.user.create({ data: { name: "Doc Waiter", email: WAITER.email, pinHash: await hash(WAITER.pin), role: "WAITER" } });
  await prisma.user.create({ data: { name: "Doc Cashier", email: CASHIER.email, pinHash: await hash(CASHIER.pin), role: "CASHIER" } });
  const manager = await prisma.user.create({ data: { name: "Doc Manager", email: MANAGER.email, pinHash: await hash(MANAGER.pin), role: "MANAGER" } });

  if (!(await prisma.businessDay.findFirst({ where: { isClosed: false } }))) {
    await prisma.businessDay.create({ data: { openedById: manager.id } });
  }
  for (const [key, value] of [["order_number", 120000], ["bill_number", 0], ["receipt_number", 125000], ["shift_number", 0]] as const) {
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
  const cat = await prisma.category.create({ data: { name: "Documents Test Menu" } });
  chicken = (await prisma.menuItem.create({ data: { categoryId: cat.id, name: "Doc Chicken", price: 500 } })).id;
  chips = (await prisma.menuItem.create({ data: { categoryId: cat.id, name: "Doc Chips", price: 200 } })).id;
  juice = (await prisma.menuItem.create({ data: { categoryId: cat.id, name: "Doc Fresh Juice", price: 200 } })).id;

  waiterToken = await login(WAITER);
  cashierToken = await login(CASHIER);
  managerToken = await login(MANAGER);
}, 60_000);

afterAll(async () => {
  // Leave the shared settings exactly as other test files expect them.
  await prisma.restaurantSettings.update({ where: { id: "default" }, data: { kotShowLogo: false, receiptPriceMode: "LINE_TOTAL" } });
  await prisma.$disconnect();
});

describe("RECEIPT / BILL / KOT on real POS data", () => {
  it("TEST 1 — one order, three items: KOT has all three, bill and receipt total their sum", async () => {
    const tableId = await freshTable();
    const order = await sendOrder(tableId, [
      { menuItemId: chicken, quantity: 1 },
      { menuItemId: chips, quantity: 1 },
      { menuItemId: juice, quantity: 1 },
    ]);

    const kot = await doc(`/kots/${order.kitchenOrderId}`, waiterToken);
    expect(kot.kind).toBe("KOT");
    expect(kot.number).toBe(`K${order.orderNumber}`);
    expect(itemRows(kot).map((r) => [r.item, r.qty, r.last])).toEqual([
      ["DOC CHICKEN", "1", "-"],
      ["DOC CHIPS", "1", "-"],
      ["DOC FRESH JUICE", "1", "-"],
    ]);
    expect(JSON.stringify(kot)).not.toMatch(/\d+\.\d\d/); // no prices anywhere on a KOT

    const bill = await doc(`/bills/table/${tableId}`, waiterToken);
    expect(pairValue(bill, "TOTAL:")).toBe("900.00");
    expect(pairValue(bill, "Waiter:")).toBeUndefined();
    expect(bill.rows).toContainEqual({ kind: "center", text: "Waiter: Doc Waiter" });

    await printBill(tableId);
    const { receipt } = await openAndPay(tableId, 900);
    const rec = await doc(`/receipts/${receipt.id}`, cashierToken);
    expect(rec.number).toBe(`R${receipt.receiptNumber}`);
    expect(pairValue(rec, "TOTAL:")).toBe("900.00");
    expect(pairValue(rec, "Received:")).toBe("900.00");
    expect(pairValue(rec, "Change:")).toBe("0.00");
    expect(itemRows(rec)).toHaveLength(3);
  });

  it("TEST 2 — several KOTs on one table: each KOT only its own items; ONE bill and receipt total, never per-order totals", async () => {
    const tableId = await freshTable();
    const first = await sendOrder(tableId, [
      { menuItemId: chicken, quantity: 1 },
      { menuItemId: chips, quantity: 1 },
    ]);
    const second = await sendOrder(tableId, [{ menuItemId: juice, quantity: 1 }]);

    const kot1 = await doc(`/kots/${first.kitchenOrderId}`, waiterToken);
    const kot2 = await doc(`/kots/${second.kitchenOrderId}`, waiterToken);
    expect(itemRows(kot1).map((r) => r.item)).toEqual(["DOC CHICKEN", "DOC CHIPS"]);
    expect(itemRows(kot2).map((r) => r.item)).toEqual(["DOC FRESH JUICE"]);
    expect(kot1.number).not.toBe(kot2.number);

    const bill = await doc(`/bills/table/${tableId}`, waiterToken);
    expect(itemRows(bill).map((r) => [r.item, r.qty, r.last])).toEqual([
      ["Doc Chicken", "1", "500.00"],
      ["Doc Chips", "1", "200.00"],
      ["Doc Fresh Juice", "1", "200.00"],
    ]);
    expect(pairValue(bill, "TOTAL:")).toBe("900.00");
    const values = bill.rows.flatMap((r) => (r.kind === "pair" ? [r.value] : []));
    expect(values).not.toContain("700.00"); // no "Order 1 total"

    await printBill(tableId);
    const { receipt } = await openAndPay(tableId, 900);
    const rec = await doc(`/receipts/${receipt.id}`, cashierToken);
    expect(pairValue(rec, "TOTAL:")).toBe("900.00");
    expect(itemRows(rec)).toHaveLength(3);
  });

  it("TEST 3 — cash with change: total, received and change are the real figures", async () => {
    const tableId = await freshTable();
    await sendOrder(tableId, [{ menuItemId: chicken, quantity: 1 }, { menuItemId: chips, quantity: 1 }, { menuItemId: juice, quantity: 1 }]);
    await printBill(tableId);
    const { receipt } = await openAndPay(tableId, 1000);
    const rec = await doc(`/receipts/${receipt.id}`, cashierToken);
    expect(pairValue(rec, "TOTAL:")).toBe("900.00");
    expect(pairValue(rec, "Payment:")).toBe("Cash");
    expect(pairValue(rec, "Received:")).toBe("1,000.00");
    expect(pairValue(rec, "Change:")).toBe("100.00");
  });

  it("TEST 4 — M-Pesa: the existing workflow is unchanged and the receipt shows the channel and reference", async () => {
    const tableId = await freshTable();
    await sendOrder(tableId, [{ menuItemId: chicken, quantity: 1 }]);
    await printBill(tableId);
    const { receipt, bill } = await openAndPay(tableId, 500, { methodCode: "MPESA", channel: "M-Pesa Paybill", reference: "DOCREF123" });
    expect((await prisma.bill.findUniqueOrThrow({ where: { id: bill.id } })).status).toBe("PAID");
    const rec = await doc(`/receipts/${receipt.id}`, cashierToken);
    expect(pairValue(rec, "Payment:")).toBe("M-Pesa Paybill");
    expect(pairValue(rec, "Reference:")).toBe("DOCREF123");
    expect(pairValue(rec, "Received:")).toBe("500.00");
    expect(pairValue(rec, "Change:")).toBe("0.00");
  });

  it("TEST 6 — multiple quantities: Qty 3 and the price follows the existing total", async () => {
    const tableId = await freshTable();
    await sendOrder(tableId, [{ menuItemId: chicken, quantity: 3 }]);
    const bill = await doc(`/bills/table/${tableId}`, waiterToken);
    expect(itemRows(bill)).toEqual([expect.objectContaining({ item: "Doc Chicken", qty: "3", last: "1,500.00" })]);
    expect(pairValue(bill, "TOTAL:")).toBe("1,500.00");
  });

  it("TEST 9/10 — numbers are permanent: previews never assign, change or duplicate anything", async () => {
    const tableId = await freshTable();
    await sendOrder(tableId, [{ menuItemId: chicken, quantity: 1 }]);

    // Before the first print the bill has no number, and previewing gives it none.
    const before = await snapshotCounts();
    const unprinted = await doc(`/bills/table/${tableId}`, waiterToken);
    await doc(`/bills/table/${tableId}`, cashierToken);
    expect(unprinted.number).toBeNull();
    expect(await snapshotCounts()).toEqual(before);

    // First print reserves the number; every preview and reprint keeps it.
    await printBill(tableId);
    const printed = await doc(`/bills/table/${tableId}`, waiterToken);
    expect(printed.number).toMatch(/^B\d+$/);
    expect(await doc(`/bills/table/${tableId}`, waiterToken)).toEqual(printed);
    const reprint = await request(app)
      .post(`/api/v1/tables/${tableId}/bill/print`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ reprint: true, reason: "Customer asked for another copy" });
    expect(reprint.status).toBe(200);
    expect((await doc(`/bills/table/${tableId}`, waiterToken)).number).toBe(printed.number);

    // The cashier's bill is the same bill, with the same number.
    const { bill, receipt } = await openAndPay(tableId, 500);
    expect(`B${bill.billNumber}`).toBe(printed.number);

    // Reopening the receipt, any number of times, shows the same receipt.
    const counts = await snapshotCounts();
    const r1 = await doc(`/receipts/${receipt.id}`, cashierToken);
    const r2 = await doc(`/receipts/${receipt.id}`, managerToken);
    expect(r2).toEqual(r1);
    expect(r1.number).toBe(`R${receipt.receiptNumber}`);
    expect(await snapshotCounts()).toEqual(counts);
  });

  it("previews are read-only: no order, KOT, bill, payment, receipt, audit entry or table change", async () => {
    const tableId = await freshTable();
    const order = await sendOrder(tableId, [{ menuItemId: chips, quantity: 2 }]);
    const tableBefore = await prisma.restaurantTable.findUniqueOrThrow({ where: { id: tableId } });
    const before = await snapshotCounts();
    for (let i = 0; i < 3; i++) {
      await doc(`/kots/${order.kitchenOrderId}`, waiterToken);
      await doc(`/bills/table/${tableId}`, waiterToken);
    }
    expect(await snapshotCounts()).toEqual(before);
    expect(await prisma.restaurantTable.findUniqueOrThrow({ where: { id: tableId } })).toEqual(tableBefore);
  });

  it("a cancelled order drops off the bill, matching the existing bill total", async () => {
    const tableId = await freshTable();
    await sendOrder(tableId, [{ menuItemId: chicken, quantity: 1 }]);
    const extra = await sendOrder(tableId, [{ menuItemId: juice, quantity: 1 }]);
    await request(app)
      .post(`/api/v1/orders/${extra.id}/cancel-request`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ reason: "Customer changed their mind" });
    const bill = await doc(`/bills/table/${tableId}`, waiterToken);
    expect(itemRows(bill).map((r) => r.item)).toEqual(["Doc Chicken"]);
    expect(pairValue(bill, "TOTAL:")).toBe("500.00");
    const { bill: opened } = await (async () => {
      await printBill(tableId);
      return openAndPay(tableId, 500);
    })();
    expect(Number(opened.total)).toBe(500);
  });

  it("each document is visible only to the roles that can already print it", async () => {
    const tableId = await freshTable();
    const order = await sendOrder(tableId, [{ menuItemId: chips, quantity: 1 }]);
    expect((await request(app).get(`/api/v1/documents/kots/${order.kitchenOrderId}`)).status).toBe(401);
    expect(
      (await request(app).get(`/api/v1/documents/kots/${order.kitchenOrderId}`).set("Authorization", `Bearer ${cashierToken}`)).status
    ).toBe(403);
    await printBill(tableId);
    const { receipt } = await openAndPay(tableId, 200);
    expect(
      (await request(app).get(`/api/v1/documents/receipts/${receipt.id}`).set("Authorization", `Bearer ${waiterToken}`)).status
    ).toBe(403);
  });

  it("manager settings: phone printed from settings, KOT logo and price column are switchable", async () => {
    const saved = await request(app)
      .patch("/api/v1/settings")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ phone: "0708775651", kotShowLogo: true, receiptPriceMode: "UNIT_PRICE" });
    expect(saved.status).toBe(200);
    expect(saved.body.data).toMatchObject({ phone: "0708775651", kotShowLogo: true, receiptPriceMode: "UNIT_PRICE" });

    const tableId = await freshTable();
    const order = await sendOrder(tableId, [{ menuItemId: chicken, quantity: 3 }]);
    const kot = await doc(`/kots/${order.kitchenOrderId}`, waiterToken);
    expect(kot.rows[0]).toEqual({ kind: "logo" });
    expect(kot.rows).toContainEqual({ kind: "center", text: "Tel: 0708775651" });
    const bill = await doc(`/bills/table/${tableId}`, waiterToken);
    expect(itemRows(bill)[0]).toMatchObject({ qty: "3", last: "500.00" }); // unit price
    expect(pairValue(bill, "TOTAL:")).toBe("1,500.00");

    await request(app)
      .patch("/api/v1/settings")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ phone: "", kotShowLogo: false, receiptPriceMode: "LINE_TOTAL" });
  });
});
