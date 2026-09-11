import net from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import bcrypt from "bcryptjs";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";

const app = createApp();

// Distinct from finance.test.ts's 1501-1504 range — these fixtures bypass
// userService's isPinTaken() uniqueness guard (they insert straight via
// prisma.user.create), so two test files reusing the same PIN string is a
// real collision: findUserByPin's bcrypt-compare loop returns whichever
// same-PIN user was created first, silently authenticating as the wrong
// account. Confirmed as the root cause of a real, full-suite-only failure
// (menuImages.test.ts vs shift.test.ts both using "1602") — this file's
// PINs happened to collide with finance.test.ts's too, just silently
// (same roles at the same PINs, so the wrong-user swap went unnoticed).
const WAITER = { email: "printer-waiter@bitbladi.dev", pin: "1511" };
const CASHIER = { email: "printer-cashier@bitbladi.dev", pin: "1512" };
const MANAGER = { email: "printer-manager@bitbladi.dev", pin: "1513" };

let waiterToken: string;
let cashierToken: string;
let managerToken: string;
let chickenId: string;

// A real local TCP listener standing in for the physical printer — since
// printing now does a genuine ESC/POS network write (§ real printing,
// product decision 2026-09-07), a "prints successfully" test has to point
// at something that's actually listening, not a fake LAN IP like 10.0.0.5
// (which merely happened to report fake success under the old
// logger.info-only stand-in). Every byte the app writes lands here for real.
let testPrinterServer: net.Server;
let testPrinterPort: number;
const receivedByTestPrinter: Buffer[] = [];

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
  // A stray printer row left by another file could otherwise get picked up
  // ahead of this file's own printer by findFirst's unordered match (see
  // the matching afterAll comment).
  await prisma.printer.deleteMany({});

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

  testPrinterServer = net.createServer((socket) => {
    socket.on("data", (chunk) => receivedByTestPrinter.push(chunk));
  });
  await new Promise<void>((resolve) => testPrinterServer.listen(0, "127.0.0.1", () => resolve()));
  const address = testPrinterServer.address();
  if (address === null || typeof address === "string") throw new Error("expected an AddressInfo");
  testPrinterPort = address.port;
// The 3 sequential logins above are each an O(n) bcrypt-compare scan over
// *every* active user in the shared test.db (findUserByPin has no index to
// look up by — see pinAuth.ts), and that db is never reset between files in
// a run. Confirmed directly this session: vitest's default 10s hookTimeout
// was enough on its own to make this file flaky, purely from run-order
// variance — see vitest.config.ts's hookTimeout comment for the full story
// and the actual fix (a global timeout, not a per-file one).
});

afterAll(async () => {
  // Leftover printer rows here point at a now-closed local test listener —
  // a later file's own print-success test would otherwise silently pick
  // this dead one up via findFirst's unordered match (§ real printing,
  // product decision 2026-09-07: no more fake success, so a stale/dead
  // printer row now genuinely breaks another file's print attempt).
  await prisma.printer.deleteMany({});
  await new Promise<void>((resolve) => testPrinterServer.close(() => resolve()));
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

    // Re-enable, and point it at the real local test listener — every
    // later test in this file that expects a print to actually succeed
    // relies on this being a reachable address, not the fake 10.0.0.5 this
    // row was created with just to exercise the create/update endpoints.
    await request(app)
      .patch(`/api/v1/printers/${created.body.data.id}`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ isEnabled: true, ip: "127.0.0.1", port: testPrinterPort });
  });
});

describe("One printer handles both KOT and RECEIPT (one-printer mode)", () => {
  it("prints the KOT on SEND ORDER using the single ALL-type printer", async () => {
    receivedByTestPrinter.length = 0;
    const tableId = await createTable("PRINTER-ONE-01");
    const created = await sendOrder(tableId, 1);
    expect(created.order.kotPrintedAt).not.toBeNull();
    expect(created.order.kotPrintFailedAt).toBeNull();

    // Real end-to-end proof: the actual bytes for this order reached the
    // real TCP listener standing in for the printer, not just a DB flag.
    await new Promise((r) => setTimeout(r, 50));
    const receivedText = Buffer.concat(receivedByTestPrinter).toString("utf-8");
    expect(receivedText).toContain(`K${created.order.orderNumber}`);
    // The KOT is the one ticket that never carries the logo picture.
    expect(Buffer.concat(receivedByTestPrinter).includes(Buffer.from([0x1d, 0x76, 0x30]))).toBe(false);
  });

  it("includes the kitchen note and sums item quantities (not unique lines) into TOTAL ITEMS", async () => {
    receivedByTestPrinter.length = 0;
    const tableId = await createTable("PRINTER-NOTE-01");
    const res = await request(app)
      .post("/api/v1/orders")
      .set("Authorization", `Bearer ${waiterToken}`)
      .send({
        tableId,
        items: [
          { menuItemId: chickenId, quantity: 2 },
          { menuItemId: chickenId, quantity: 3 },
        ],
        notes: "PLEASE MAKE WELL DONE",
      });
    expect(res.body.data.order.kotPrintedAt).not.toBeNull();

    await new Promise((r) => setTimeout(r, 50));
    const receivedText = Buffer.concat(receivedByTestPrinter).toString("utf-8");
    expect(receivedText).toContain("SPECIAL NOTE");
    expect(receivedText).toContain("PLEASE MAKE WELL DONE");
    // 2 + 3 = 5 total items, not "2 lines".
    expect(receivedText).toContain("TOTAL ITEMS: 5");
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

    receivedByTestPrinter.length = 0;
    const payment = await request(app)
      .post("/api/v1/payments")
      .set("Authorization", `Bearer ${cashierToken}`)
      .send({ billId: bill.id, amount: 500, methodCode: "CASH", idempotencyKey: `printer-${tableId}` });

    expect(payment.status).toBe(201);
    expect(payment.body.data.receipt.printedAt).not.toBeNull();
    expect(payment.body.data.receipt.printFailedAt).toBeNull();

    // The receipt's real bytes: the logo picture first, then the receipt
    // (the name line comes from Restaurant Settings, so anchor on Receipt #).
    await new Promise((r) => setTimeout(r, 50));
    const received = Buffer.concat(receivedByTestPrinter);
    const logoAt = received.indexOf(Buffer.from([0x1d, 0x76, 0x30]));
    expect(logoAt).toBeGreaterThan(-1);
    expect(logoAt).toBeLessThan(received.indexOf(Buffer.from("Receipt #:")));
    expect(received.toString("utf-8")).toContain("THANK YOU");
    expect(received.toString("utf-8")).toContain("Please Come Again");
  });

  it("prints the waiter's pre-payment bill directly to the printer — no PDF, no preview step (§ product decision 2026-09-09)", async () => {
    receivedByTestPrinter.length = 0;
    const tableId = await createTable("PRINTER-ONE-03");
    await sendOrder(tableId, 2); // 2x Printer Test Chicken @ 500 = 1000

    const printBill = await request(app)
      .post(`/api/v1/tables/${tableId}/bill/print`)
      .set("Authorization", `Bearer ${waiterToken}`);

    expect(printBill.status).toBe(200);
    expect(printBill.body.data.success).toBe(true);
    expect(printBill.body.data.reason).toBeNull();
    // The table state reflects a successful print — no failure recorded.
    expect(printBill.body.data.table.activeSession.billPrintedAt).not.toBeNull();
    expect(printBill.body.data.table.activeSession.billPrintFailedAt).toBeNull();

    await new Promise((r) => setTimeout(r, 50));
    const receivedText = Buffer.concat(receivedByTestPrinter).toString("utf-8");
    expect(receivedText).toContain("Bill #:");
    expect(receivedText).toContain("PRINTER-ONE-03");
    expect(receivedText).toContain("Printer Test Chicken");
    expect(receivedText).toContain("1,000");
    // The bill carries the logo picture, like every customer ticket.
    expect(Buffer.concat(receivedByTestPrinter).includes(Buffer.from([0x1d, 0x76, 0x30]))).toBe(true);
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
  it("rejects a waiter searching — order search is for settling payment, which is cashier/manager/owner-only", async () => {
    const tableId = await createTable("PRINTER-SEARCH-WAITER-01");
    const created = await sendOrder(tableId, 1);

    const res = await request(app)
      .get(`/api/v1/orders/search?orderNumber=${created.order.orderNumber}`)
      .set("Authorization", `Bearer ${waiterToken}`);
    expect(res.status).toBe(403);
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
