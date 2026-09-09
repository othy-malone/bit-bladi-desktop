import net from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import bcrypt from "bcryptjs";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";

// A real local TCP listener standing in for the physical printer — printing
// now does a genuine ESC/POS network write (§ real printing, product
// decision 2026-09-07), so "prints successfully" has to point at something
// actually listening, not a fake LAN IP.
let testPrinterServer: net.Server;
let testPrinterPort: number;

const app = createApp();

const WAITER = { email: "billing-waiter@bitbladi.dev", pin: "1301" };
const CASHIER = { email: "billing-cashier@bitbladi.dev", pin: "1302" };
const MANAGER = { email: "billing-manager@bitbladi.dev", pin: "1304" };

let waiterToken: string;
let cashierToken: string;
let managerToken: string;
let chickenId: string;

async function createTable(number: string) {
  const table = await prisma.restaurantTable.create({ data: { number, capacity: 4 } });
  return table.id;
}

async function sendOrder(tableId: string, quantity: number) {
  const res = await request(app)
    .post("/api/v1/orders")
    .set("Authorization", `Bearer ${waiterToken}`)
    .send({ tableId, items: [{ menuItemId: chickenId, quantity }] });
  return res.body.data;
}

async function openBill(tableId: string) {
  const res = await request(app)
    .post("/api/v1/bills")
    .set("Authorization", `Bearer ${cashierToken}`)
    .send({ tableId });
  return res;
}

/** Payment is gated on the waiter's pre-payment bill having been printed — see paymentService.recordPayment. */
async function printBill(tableId: string) {
  return request(app)
    .post(`/api/v1/tables/${tableId}/bill/print`)
    .set("Authorization", `Bearer ${waiterToken}`);
}

async function pay(
  billId: string,
  amount: number,
  methodCode = "CASH",
  idempotencyKey?: string,
  reference?: string
) {
  return request(app)
    .post("/api/v1/payments")
    .set("Authorization", `Bearer ${cashierToken}`)
    .send({
      billId,
      amount,
      methodCode,
      idempotencyKey,
      reference: reference ?? (methodCode === "MPESA" ? "TEST-MPESA-REF" : undefined),
    });
}

beforeAll(async () => {
  // The "no printer configured" test below assumes a clean slate, but the
  // test.db is shared across all test files in a run — another file may
  // have already created one (see kitchen.test.ts for the same fix).
  await prisma.printer.deleteMany({});

  const waiterPinHash = await bcrypt.hash(WAITER.pin, 10);
  const cashierPinHash = await bcrypt.hash(CASHIER.pin, 10);
  const managerPinHash = await bcrypt.hash(MANAGER.pin, 10);
  const ownerPinHash = await bcrypt.hash("1303", 10);
  await prisma.user.create({
    data: { name: "Billing Waiter", email: WAITER.email, pinHash: waiterPinHash, role: "WAITER" },
  });
  await prisma.user.create({
    data: { name: "Billing Cashier", email: CASHIER.email, pinHash: cashierPinHash, role: "CASHIER" },
  });
  await prisma.user.create({
    data: { name: "Billing Manager", email: MANAGER.email, pinHash: managerPinHash, role: "MANAGER" },
  });
  const owner = await prisma.user.create({
    data: { name: "Billing Owner", email: "billing-owner@bitbladi.dev", pinHash: ownerPinHash, role: "OWNER" },
  });
  await prisma.businessDay.create({ data: { openedById: owner.id } });

  const category = await prisma.category.create({ data: { name: "Billing Test Category" } });
  const chicken = await prisma.menuItem.create({
    data: { categoryId: category.id, name: "Billing Chicken", price: 500 },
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
    create: { key: "order_number", value: 20000 },
  });
  await prisma.counter.upsert({
    where: { key: "receipt_number" },
    update: {},
    create: { key: "receipt_number", value: 30000 },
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
  // Leftover printer rows here point at a now-closed local test listener —
  // a later file's own print-success test would otherwise silently pick
  // this dead one up via findFirst's unordered match (§ real printing,
  // product decision 2026-09-07: no more fake success, so a stale/dead
  // printer row now genuinely breaks another file's print attempt).
  await prisma.printer.deleteMany({});
  if (testPrinterServer) await new Promise<void>((resolve) => testPrinterServer.close(() => resolve()));
  await prisma.$disconnect();
});

describe("POST /api/v1/bills", () => {
  it("rejects a waiter opening a bill or settling payment — a waiter only prints the bill; the cashier settles it (product decision, 2026-09-06)", async () => {
    const tableId = await createTable("BILL-RBAC");
    await sendOrder(tableId, 1);

    const waiterOpenRes = await request(app)
      .post("/api/v1/bills")
      .set("Authorization", `Bearer ${waiterToken}`)
      .send({ tableId });
    expect(waiterOpenRes.status).toBe(403);

    await printBill(tableId);

    const cashierOpenRes = await openBill(tableId);
    expect(cashierOpenRes.status).toBe(201);
    const bill = cashierOpenRes.body.data.bill;

    const waiterPaymentRes = await request(app)
      .post("/api/v1/payments")
      .set("Authorization", `Bearer ${waiterToken}`)
      .send({ billId: bill.id, amount: 500, methodCode: "CASH", idempotencyKey: `waiter-settle-${tableId}` });
    expect(waiterPaymentRes.status).toBe(403);

    const cashierPaymentRes = await pay(bill.id, 500, "CASH", `cashier-settle-${tableId}`);
    expect(cashierPaymentRes.status).toBe(201);
    expect(cashierPaymentRes.body.data.bill.status).toBe("PAID");
  });

  it("rejects a table with no open orders", async () => {
    const tableId = await createTable("BILL-EMPTY");
    const res = await openBill(tableId);
    expect(res.status).toBe(409);
  });

  it("rejects opening a bill for a table whose only order was cancelled — nothing is actually owed", async () => {
    // Regression: the session stays open after its one order is cancelled,
    // but there's no real, standing order a waiter placed — opening a bill
    // here used to silently create a $0 bill with no orders on it, which
    // then showed up as a "pending bill" nobody ever actually placed.
    const tableId = await createTable("BILL-CANCELLED-ONLY");
    const created = await sendOrder(tableId, 1);

    const cancelled = await request(app)
      .post(`/api/v1/orders/${created.order.id}/cancel-request`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ reason: "Customer changed their mind" });
    expect(cancelled.status).toBe(201);

    const res = await openBill(tableId);
    expect(res.status).toBe(409);

    const bills = await prisma.bill.findMany({ where: { tableSession: { tableId } } });
    expect(bills).toHaveLength(0);
  });

  it("voids a bill that was already opened once its only order gets cancelled — it must not linger as an unpayable OPEN bill", async () => {
    // Regression (the actual bug reported): a cashier opens the bill screen
    // while the order is still active (a real Bill row is created), then a
    // manager cancels that order. The table frees up correctly, but the
    // Bill itself was never touched — left OPEN with a $0 balance it can
    // never be paid off (recordPayment refuses both zero and positive
    // amounts once balance <= 0), so it showed up forever as a "pending
    // bill" that nobody could resolve, for an order the waiter no longer
    // has standing.
    const tableId = await createTable("BILL-VOID-ON-CANCEL");
    const created = await sendOrder(tableId, 1);
    const bill = (await openBill(tableId)).body.data.bill;
    expect(bill.status).toBe("OPEN");
    expect(bill.total).toBe("500");

    const cancelled = await request(app)
      .post(`/api/v1/orders/${created.order.id}/cancel-request`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ reason: "Customer left" });
    expect(cancelled.status).toBe(201);

    const voided = await prisma.bill.findUniqueOrThrow({ where: { id: bill.id } });
    expect(voided.status).toBe("VOIDED");
    expect(voided.total.toString()).toBe("0");

    const table = await request(app).get(`/api/v1/tables/${tableId}`).set("Authorization", `Bearer ${cashierToken}`);
    expect(table.body.data.status).toBe("AVAILABLE");

    // A voided bill can never be paid, even if someone tries directly.
    const payAttempt = await pay(bill.id, 100, "CASH");
    expect(payAttempt.status).toBe(409);
  });

  it("opens a bill covering the table's order and is idempotent on repeat calls", async () => {
    const tableId = await createTable("BILL-01");
    await sendOrder(tableId, 2);

    const first = await openBill(tableId);
    expect(first.status).toBe(201);
    expect(first.body.data.bill.total).toBe("1000");
    expect(first.body.data.bill.orders).toHaveLength(1);

    const second = await openBill(tableId);
    expect(second.body.data.bill.id).toBe(first.body.data.bill.id);
    expect(second.body.data.bill.orders).toHaveLength(1);

    // A second round sent after the bill was opened gets folded in (§12 "combine orders").
    await sendOrder(tableId, 1);
    const third = await openBill(tableId);
    expect(third.body.data.bill.id).toBe(first.body.data.bill.id);
    expect(third.body.data.bill.orders).toHaveLength(2);
    expect(third.body.data.bill.total).toBe("1500");
  });

  it("creates exactly one bill when two requests race to open it concurrently", async () => {
    // Regression test: this used to create two separate OPEN bills for the
    // same session (found via manual testing — React StrictMode
    // double-invoking the "open bill" effect on mount raced two real
    // requests). Bill.tableSessionId is now unique and the service falls
    // back to the winner's row on conflict.
    const tableId = await createTable("BILL-RACE");
    await sendOrder(tableId, 1);

    const [a, b] = await Promise.all([openBill(tableId), openBill(tableId)]);
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    expect(a.body.data.bill.id).toBe(b.body.data.bill.id);

    const table = await prisma.restaurantTable.findUniqueOrThrow({ where: { id: tableId } });
    const session = await prisma.tableSession.findFirstOrThrow({
      where: { tableId: table.id, closedAt: null },
    });
    const bills = await prisma.bill.findMany({ where: { tableSessionId: session.id } });
    expect(bills).toHaveLength(1);
  });
});

describe("POST /api/v1/payments — full settlement", () => {
  it("rejects settling a bill before the waiter has printed it, then accepts it once printed", async () => {
    const tableId = await createTable("BILL-NOPRINT-01");
    await sendOrder(tableId, 1);
    const bill = (await openBill(tableId)).body.data.bill;

    const before = await pay(bill.id, 500, "CASH");
    expect(before.status).toBe(409);

    await printBill(tableId);

    const after = await pay(bill.id, 500, "CASH");
    expect(after.status).toBe(201);
    expect(after.body.data.bill.status).toBe("PAID");
  });

  it("settles the bill, frees the table, and creates a print-failed receipt (no printer configured)", async () => {
    const tableId = await createTable("BILL-PAY-01");
    await sendOrder(tableId, 1);
    const bill = (await openBill(tableId)).body.data.bill;
    await printBill(tableId);

    const res = await pay(bill.id, 500, "CASH");
    expect(res.status).toBe(201);
    expect(res.body.data.bill.status).toBe("PAID");
    expect(res.body.data.bill.balance).toBe("0");
    expect(res.body.data.table.status).toBe("AVAILABLE");
    expect(res.body.data.table.activeSession).toBeNull();
    expect(res.body.data.change).toBe("0");
    expect(res.body.data.receipt.printedAt).toBeNull();
    expect(res.body.data.receipt.printFailedAt).not.toBeNull();
  });

  it("rejects paying an already-settled bill", async () => {
    const tableId = await createTable("BILL-PAY-02");
    await sendOrder(tableId, 1);
    const bill = (await openBill(tableId)).body.data.bill;
    await printBill(tableId);
    await pay(bill.id, 500, "CASH");

    const again = await pay(bill.id, 500, "CASH");
    expect(again.status).toBe(409);
  });

  it("computes change on overpayment", async () => {
    const tableId = await createTable("BILL-PAY-03");
    await sendOrder(tableId, 1);
    const bill = (await openBill(tableId)).body.data.bill;
    await printBill(tableId);

    const res = await pay(bill.id, 600, "CASH");
    expect(res.status).toBe(201);
    expect(res.body.data.change).toBe("100");
    expect(res.body.data.bill.status).toBe("PAID");
  });

  it("rejects an M-Pesa payment with no reference/transaction code", async () => {
    const tableId = await createTable("BILL-MPESA-NOREF");
    await sendOrder(tableId, 1);
    const bill = (await openBill(tableId)).body.data.bill;

    const res = await request(app)
      .post("/api/v1/payments")
      .set("Authorization", `Bearer ${cashierToken}`)
      .send({ billId: bill.id, amount: 500, methodCode: "MPESA" }); // no reference on purpose
    expect(res.status).toBe(400);
  });

  it("accepts an M-Pesa payment once a reference is supplied, and records it on the payment", async () => {
    const tableId = await createTable("BILL-MPESA-REF");
    await sendOrder(tableId, 1);
    const bill = (await openBill(tableId)).body.data.bill;
    await printBill(tableId);

    const res = await pay(bill.id, 500, "MPESA", undefined, "QA1B2C3D4E");
    expect(res.status).toBe(201);
    expect(res.body.data.payment.reference).toBe("QA1B2C3D4E");
  });

  it("is idempotent when the same idempotencyKey is replayed", async () => {
    const tableId = await createTable("BILL-PAY-04");
    await sendOrder(tableId, 1);
    const bill = (await openBill(tableId)).body.data.bill;
    await printBill(tableId);

    const key = `test-key-${tableId}`;
    const first = await pay(bill.id, 500, "CASH", key);
    const replay = await pay(bill.id, 500, "CASH", key);

    expect(first.status).toBe(201);
    expect(replay.status).toBe(201);
    expect(replay.body.data.payment.id).toBe(first.body.data.payment.id);

    const payments = await prisma.payment.findMany({ where: { billId: bill.id } });
    expect(payments).toHaveLength(1);
  });

  it("two cashiers racing to fully settle the same bill at the same instant — only one payment is accepted (§ Phase 4/5 gap-rectification, 2026-09-07)", async () => {
    const tableId = await createTable("BILL-PAY-RACE");
    await sendOrder(tableId, 1);
    const bill = (await openBill(tableId)).body.data.bill;
    await printBill(tableId);

    // Two different idempotency keys — this is not a replay of one request,
    // it's two independent cashier terminals genuinely racing to settle the
    // same bill in full at the same instant. recordPayment runs Serializable
    // on Postgres for exactly this (see its own doc comment); on SQLite the
    // single-writer model already serializes the two transactions, so
    // whichever commits first marks the bill PAID and the second must see
    // that and be rejected — the bill must never end up double-paid.
    const [first, second] = await Promise.all([
      pay(bill.id, 500, "CASH", `race-a-${tableId}`),
      pay(bill.id, 500, "CASH", `race-b-${tableId}`),
    ]);

    const statuses = [first.status, second.status].sort();
    expect(statuses).toEqual([201, 409]);

    const payments = await prisma.payment.findMany({ where: { billId: bill.id, voidedAt: null } });
    expect(payments).toHaveLength(1);
    expect(payments[0]!.amount.toString()).toBe("500");

    const finalBill = await prisma.bill.findUniqueOrThrow({ where: { id: bill.id } });
    expect(finalBill.status).toBe("PAID");
  });
});

describe("POST /api/v1/payments — partial settlement", () => {
  it("moves orders to PARTIALLY_PAID and keeps the table occupied until fully paid", async () => {
    const tableId = await createTable("BILL-PARTIAL-01");
    await sendOrder(tableId, 2); // total 1000
    const bill = (await openBill(tableId)).body.data.bill;
    await printBill(tableId);

    const firstPayment = await pay(bill.id, 400, "CASH");
    expect(firstPayment.status).toBe(201);
    expect(firstPayment.body.data.bill.status).toBe("OPEN");
    expect(firstPayment.body.data.bill.balance).toBe("600");
    expect(firstPayment.body.data.table.status).toBe("OCCUPIED");
    expect(firstPayment.body.data.bill.orders[0].status).toBe("PARTIALLY_PAID");

    const secondPayment = await pay(bill.id, 600, "MPESA");
    expect(secondPayment.status).toBe(201);
    expect(secondPayment.body.data.bill.status).toBe("PAID");
    expect(secondPayment.body.data.bill.balance).toBe("0");
    expect(secondPayment.body.data.table.status).toBe("AVAILABLE");
    expect(secondPayment.body.data.bill.payments).toHaveLength(2);
  });
});

describe("Receipts", () => {
  it("serves a PDF for a receipt", async () => {
    const tableId = await createTable("BILL-RECEIPT-01");
    await sendOrder(tableId, 1);
    const bill = (await openBill(tableId)).body.data.bill;
    await printBill(tableId);
    const paymentRes = await pay(bill.id, 500, "CASH");
    const receiptId = paymentRes.body.data.receipt.id;

    const pdf = await request(app)
      .get(`/api/v1/receipts/${receiptId}/pdf`)
      .set("Authorization", `Bearer ${cashierToken}`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers["content-type"]).toContain("application/pdf");
  });

  it("marks a receipt printed once a printer exists, then reprints on a second call", async () => {
    testPrinterServer = net.createServer((socket) => socket.resume());
    await new Promise<void>((resolve) => testPrinterServer.listen(0, "127.0.0.1", () => resolve()));
    const address = testPrinterServer.address();
    if (address === null || typeof address === "string") throw new Error("expected an AddressInfo");
    testPrinterPort = address.port;

    await prisma.printer.upsert({
      where: { id: "test-receipt-printer" },
      update: { ip: "127.0.0.1", port: testPrinterPort },
      create: { id: "test-receipt-printer", name: "Front Desk", type: "RECEIPT", ip: "127.0.0.1", port: testPrinterPort },
    });

    const tableId = await createTable("BILL-RECEIPT-02");
    await sendOrder(tableId, 1);
    const bill = (await openBill(tableId)).body.data.bill;
    await printBill(tableId);
    const paymentRes = await pay(bill.id, 500, "CASH");
    const receiptId = paymentRes.body.data.receipt.id;

    expect(paymentRes.body.data.receipt.printedAt).not.toBeNull();

    const reprint = await request(app)
      .post(`/api/v1/receipts/${receiptId}/print`)
      .set("Authorization", `Bearer ${cashierToken}`);
    expect(reprint.status).toBe(200);
    expect(reprint.body.data.reprintCount).toBe(1);
  });
});

describe("POST /api/v1/tables/:id/bill/print — waiter's pre-payment bill", () => {
  it("rejects printing before any order has been sent (no open session yet)", async () => {
    const tableId = await createTable("BILL-PREBILL-EMPTY");
    const res = await request(app)
      .post(`/api/v1/tables/${tableId}/bill/print`)
      .set("Authorization", `Bearer ${waiterToken}`);
    expect(res.status).toBe(404);
  });

  it("prints the bill once and records who printed it, then rejects a waiter's second attempt outright (no reprint permission)", async () => {
    const tableId = await createTable("BILL-PREBILL-01");
    await sendOrder(tableId, 2);

    const first = await request(app)
      .post(`/api/v1/tables/${tableId}/bill/print`)
      .set("Authorization", `Bearer ${waiterToken}`);
    expect(first.status).toBe(200);
    // The "Receipts" describe block above already set up a real RECEIPT-
    // type test printer that stays configured for the rest of this file
    // (only cleaned up in the file's own afterAll) — bill printing shares
    // that same RECEIPT-or-ALL printer, so this genuinely succeeds.
    expect(first.body.data.success).toBe(true);
    expect(first.body.data.reason).toBeNull();

    const table = await request(app).get(`/api/v1/tables/${tableId}`).set("Authorization", `Bearer ${waiterToken}`);
    expect(table.body.data.activeSession.billPrintedAt).not.toBeNull();
    expect(table.body.data.activeSession.billPrintedByName).toBe("Billing Waiter");

    // A waiter isn't just missing the confirmation step -- they have no
    // BILL_REPRINT permission at all, so this is a flat 403, not the 409
    // "confirm reprint?" a manager would see (§ product decision 2026-09-08).
    const second = await request(app)
      .post(`/api/v1/tables/${tableId}/bill/print`)
      .set("Authorization", `Bearer ${waiterToken}`);
    expect(second.status).toBe(403);
  });
});

describe("Bill lock (§ product decision 2026-09-08: printing the bill locks the order, KOT printing does not)", () => {
  it("lets the waiter send additional order rounds after KOT printing, as long as the bill isn't printed yet", async () => {
    const tableId = await createTable("BILL-LOCK-KOT-01");
    const first = await sendOrder(tableId, 1);
    // This test file has no printer configured, so the KOT print itself
    // fails (kotPrintFailedAt gets set) -- that's fine and expected here;
    // the point is that a *KOT print outcome* (success or failure) must
    // never be what gates a new round, only billPrintedAt does.
    expect(first.order.kotPrintedAt === null && first.order.kotPrintFailedAt !== null).toBe(true);

    const second = await sendOrder(tableId, 1); // a second round still goes through fine regardless.
    expect(second.order.id).not.toBe(first.order.id);
  });

  it("blocks a new order round once the bill is printed, with a clear message, and does not create anything", async () => {
    const tableId = await createTable("BILL-LOCK-01");
    await sendOrder(tableId, 1);
    await printBill(tableId);

    const orderCountBefore = await prisma.order.count();
    const blocked = await request(app)
      .post("/api/v1/orders")
      .set("Authorization", `Bearer ${waiterToken}`)
      .send({ tableId, items: [{ menuItemId: chickenId, quantity: 1 }] });

    expect(blocked.status).toBe(409);
    expect(blocked.body.error.message).toBe("Cannot modify order because the bill has already been printed.");
    expect(await prisma.order.count()).toBe(orderCountBefore); // nothing was created
  });

  it("stays locked across a simulated logout/login (a fresh token for the same waiter changes nothing — the lock lives in the database, not any session/browser state)", async () => {
    const tableId = await createTable("BILL-LOCK-02");
    await sendOrder(tableId, 1);
    await printBill(tableId);

    const freshLogin = await request(app).post("/api/v1/auth/login").send(WAITER);
    const freshWaiterToken = freshLogin.body.data.accessToken;

    const blocked = await request(app)
      .post("/api/v1/orders")
      .set("Authorization", `Bearer ${freshWaiterToken}`)
      .send({ tableId, items: [{ menuItemId: chickenId, quantity: 1 }] });
    expect(blocked.status).toBe(409);
  });
});

describe("Bill reprint permission (§ product decision 2026-09-08: manager/owner only, always with a reason)", () => {
  it("rejects a cashier's reprint attempt with 403 — settling payment does not imply reprint permission", async () => {
    const tableId = await createTable("BILL-REPRINT-CASHIER-01");
    await sendOrder(tableId, 1);
    await printBill(tableId);

    const res = await request(app)
      .post(`/api/v1/tables/${tableId}/bill/print`)
      .set("Authorization", `Bearer ${cashierToken}`)
      .send({ reprint: true, reason: "Customer requested another copy" });
    expect(res.status).toBe(403);
  });

  it("rejects a manager's reprint attempt with no reason (400), then succeeds once a reason is supplied, recording an audit entry each time", async () => {
    const tableId = await createTable("BILL-REPRINT-MANAGER-01");
    await sendOrder(tableId, 1);
    await printBill(tableId);
    const session = await prisma.tableSession.findFirstOrThrow({ where: { tableId } });
    const originalBillPrintedAt = session.billPrintedAt;
    expect(originalBillPrintedAt).not.toBeNull();

    const noReason = await request(app)
      .post(`/api/v1/tables/${tableId}/bill/print`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ reprint: true });
    expect(noReason.status).toBe(400);

    const firstReprint = await request(app)
      .post(`/api/v1/tables/${tableId}/bill/print`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ reprint: true, reason: "Original bill damaged" });
    expect(firstReprint.status).toBe(200);
    expect(firstReprint.body.data.success).toBe(true); // real test printer configured earlier in this file (see "Receipts" above)

    const secondReprint = await request(app)
      .post(`/api/v1/tables/${tableId}/bill/print`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ reprint: true, reason: "Customer requested another copy" });
    expect(secondReprint.status).toBe(200);

    // The lock and the original print record must be untouched by either reprint —
    // a reprint is only ever another copy, never a new print/unlock event.
    const table = await request(app).get(`/api/v1/tables/${tableId}`).set("Authorization", `Bearer ${waiterToken}`);
    expect(table.body.data.activeSession.billPrintedAt).toBe(originalBillPrintedAt!.toISOString());
    expect(table.body.data.activeSession.billReprintCount).toBe(2);

    const reprintLogs = await prisma.auditLog.findMany({
      where: { entityId: session.id, action: "BILL_REPRINTED" },
      orderBy: { createdAt: "asc" },
    });
    expect(reprintLogs).toHaveLength(2); // one per reprint, not just one for the whole session
    expect(JSON.parse(reprintLogs[0]!.newValue!).reason).toBe("Original bill damaged");
    expect(JSON.parse(reprintLogs[1]!.newValue!).reason).toBe("Customer requested another copy");
  });
});

describe("POST /api/v1/payments/:id/void", () => {
  it("rejects a cashier or waiter voiding a payment — manager/owner only", async () => {
    const tableId = await createTable("VOID-PAYMENT-RBAC-01");
    await sendOrder(tableId, 1);
    await printBill(tableId);
    const bill = (await openBill(tableId)).body.data.bill;
    const payment = (await pay(bill.id, Number(bill.total))).body.data.payment;

    const cashierAttempt = await request(app)
      .post(`/api/v1/payments/${payment.id}/void`)
      .set("Authorization", `Bearer ${cashierToken}`)
      .send({ reason: "Wrong amount entered" });
    expect(cashierAttempt.status).toBe(403);

    const waiterAttempt = await request(app)
      .post(`/api/v1/payments/${payment.id}/void`)
      .set("Authorization", `Bearer ${waiterToken}`)
      .send({ reason: "Wrong amount entered" });
    expect(waiterAttempt.status).toBe(403);
  });

  it("reverses a payment that had fully settled the bill — reopens the table and lets a corrected payment complete it", async () => {
    const tableId = await createTable("VOID-PAYMENT-FULL-01");
    await sendOrder(tableId, 1);
    await printBill(tableId);
    const bill = (await openBill(tableId)).body.data.bill;
    const payment = (await pay(bill.id, Number(bill.total))).body.data.payment;

    const settledTable = await request(app).get(`/api/v1/tables/${tableId}`).set("Authorization", `Bearer ${waiterToken}`);
    expect(settledTable.body.data.status).toBe("AVAILABLE");

    const voidRes = await request(app)
      .post(`/api/v1/payments/${payment.id}/void`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ reason: "Cashier entered the wrong amount" });
    expect(voidRes.status).toBe(200);
    expect(voidRes.body.data.payment.voidedAt).not.toBeNull();
    expect(voidRes.body.data.payment.voidReason).toBe("Cashier entered the wrong amount");
    expect(voidRes.body.data.bill.status).toBe("OPEN");
    expect(voidRes.body.data.table.status).toBe("OCCUPIED");

    // The bill is genuinely unsettled again — a fresh payment must be able to complete it.
    const reopenedTable = await request(app).get(`/api/v1/tables/${tableId}`).set("Authorization", `Bearer ${waiterToken}`);
    expect(reopenedTable.body.data.status).toBe("OCCUPIED");
    expect(reopenedTable.body.data.activeSession).not.toBeNull();

    const correctedPayment = await pay(bill.id, Number(bill.total), "CASH", `void-correction-${bill.id}`);
    expect(correctedPayment.status).toBe(201);

    const finalTable = await request(app).get(`/api/v1/tables/${tableId}`).set("Authorization", `Bearer ${waiterToken}`);
    expect(finalTable.body.data.status).toBe("AVAILABLE");
  });

  it("rejects voiding a payment that's already voided", async () => {
    const tableId = await createTable("VOID-PAYMENT-DOUBLE-01");
    await sendOrder(tableId, 1);
    await printBill(tableId);
    const bill = (await openBill(tableId)).body.data.bill;
    const payment = (await pay(bill.id, Number(bill.total))).body.data.payment;

    const firstVoid = await request(app)
      .post(`/api/v1/payments/${payment.id}/void`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ reason: "First void" });
    expect(firstVoid.status).toBe(200);

    const secondVoid = await request(app)
      .post(`/api/v1/payments/${payment.id}/void`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ reason: "Trying again" });
    expect(secondVoid.status).toBe(409);
  });

  it("voiding one partial payment leaves the bill OPEN and the table untouched (it was never closed)", async () => {
    const tableId = await createTable("VOID-PAYMENT-PARTIAL-01");
    await sendOrder(tableId, 2);
    await printBill(tableId);
    const bill = (await openBill(tableId)).body.data.bill;
    const total = Number(bill.total);
    const partialPayment = (await pay(bill.id, Math.floor(total / 2))).body.data.payment;

    const midTable = await request(app).get(`/api/v1/tables/${tableId}`).set("Authorization", `Bearer ${waiterToken}`);
    expect(midTable.body.data.status).toBe("OCCUPIED");

    const voidRes = await request(app)
      .post(`/api/v1/payments/${partialPayment.id}/void`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ reason: "Wrong payment method selected" });
    expect(voidRes.status).toBe(200);
    expect(voidRes.body.data.bill.status).toBe("OPEN");
    expect(voidRes.body.data.table.status).toBe("OCCUPIED");
  });
});

describe("GET /api/v1/reports/daily — cashier can see today's sales", () => {
  it("lets a cashier view the daily summary, but not a waiter", async () => {
    const cashierRes = await request(app)
      .get("/api/v1/reports/daily")
      .set("Authorization", `Bearer ${cashierToken}`);
    expect(cashierRes.status).toBe(200);
    expect(cashierRes.body.data.totalSales).toBeDefined();

    const waiterRes = await request(app)
      .get("/api/v1/reports/daily")
      .set("Authorization", `Bearer ${waiterToken}`);
    expect(waiterRes.status).toBe(403);
  });

  it("still keeps the other reports (staff/products/cancellations) manager/owner-only", async () => {
    const res = await request(app)
      .get("/api/v1/reports/staff")
      .set("Authorization", `Bearer ${cashierToken}`);
    expect(res.status).toBe(403);
  });
});
