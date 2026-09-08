import net from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import bcrypt from "bcryptjs";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";

const app = createApp();

// A real local TCP listener standing in for the physical printer — printing
// now does a genuine ESC/POS network write (§ real printing, product
// decision 2026-09-07), so "prints successfully" has to point at something
// actually listening, not a fake LAN IP.
let testPrinterServer: net.Server;
let testPrinterPort: number;

const WAITER = { email: "shift-waiter@bitbladi.dev", pin: "1601" };
const CASHIER1 = { email: "shift-cashier1@bitbladi.dev", pin: "1602" }; // balanced close
const CASHIER2 = { email: "shift-cashier2@bitbladi.dev", pin: "1603" }; // pending bill
const CASHIER3 = { email: "shift-cashier3@bitbladi.dev", pin: "1604" }; // cash mismatch
const CASHIER4 = { email: "shift-cashier4@bitbladi.dev", pin: "1605" }; // invalid payment (seeded directly)
const CASHIER5 = { email: "shift-cashier5@bitbladi.dev", pin: "1606" }; // manager override
const CASHIER6 = { email: "shift-cashier6@bitbladi.dev", pin: "1607" }; // ownership check
const MANAGER = { email: "shift-manager@bitbladi.dev", pin: "1608" };

let waiterToken: string;
let manager: { token: string; id: string };
let chickenId: string;
const cashierTokens: Record<string, string> = {};
const cashierIds: Record<string, string> = {};

async function login(actor: { email: string; pin: string }) {
  const res = await request(app).post("/api/v1/auth/login").send(actor);
  return res.body.data.accessToken as string;
}

async function createTable(number: string) {
  const table = await prisma.restaurantTable.create({ data: { number, capacity: 4 } });
  return table.id;
}

async function sendOrder(tableId: string, quantity = 1) {
  const res = await request(app)
    .post("/api/v1/orders")
    .set("Authorization", `Bearer ${waiterToken}`)
    .send({ tableId, items: [{ menuItemId: chickenId, quantity }] });
  return res.body.data;
}

async function openBill(cashierToken: string, tableId: string) {
  const res = await request(app)
    .post("/api/v1/bills")
    .set("Authorization", `Bearer ${cashierToken}`)
    .send({ tableId });
  return res.body.data.bill;
}

async function pay(cashierToken: string, billId: string, amount: number, idempotencyKey: string) {
  return request(app)
    .post("/api/v1/payments")
    .set("Authorization", `Bearer ${cashierToken}`)
    .send({ billId, amount, methodCode: "CASH", idempotencyKey });
}

/** Payment is gated on the waiter's pre-payment bill having been printed — see paymentService.recordPayment. */
async function printBill(tableId: string) {
  return request(app)
    .post(`/api/v1/tables/${tableId}/bill/print`)
    .set("Authorization", `Bearer ${waiterToken}`);
}

beforeAll(async () => {
  // This file's balance-gate tests assume no printer exists until they
  // create one — the test.db is shared across all test files in a run
  // (see kitchen.test.ts for the same fix), so clear the slate.
  await prisma.printer.deleteMany({});

  testPrinterServer = net.createServer((socket) => socket.resume());
  await new Promise<void>((resolve) => testPrinterServer.listen(0, "127.0.0.1", () => resolve()));
  const address = testPrinterServer.address();
  if (address === null || typeof address === "string") throw new Error("expected an AddressInfo");
  testPrinterPort = address.port;

  // This file logs in more actors than any other (8), each a real
  // bcrypt.compare scan over every active user — sequentially, that's
  // consistently the slowest beforeAll in the suite and, since vitest runs
  // recently-changed files first, it's also usually the *first* file run
  // (paying a cold-start JIT/connection cost on top). Hashing and logging
  // in are each independent per-actor, so run them concurrently instead of
  // one at a time.
  const actors = [WAITER, CASHIER1, CASHIER2, CASHIER3, CASHIER4, CASHIER5, CASHIER6, MANAGER];
  await Promise.all(
    actors.map(async (actor) => {
      const pinHash = await bcrypt.hash(actor.pin, 10);
      const role = actor === WAITER ? "WAITER" : actor === MANAGER ? "MANAGER" : "CASHIER";
      const name = actor.email.split("@")[0]!;
      await prisma.user.create({ data: { name, email: actor.email, pinHash, role } });
    })
  );
  const ownerPinHash = await bcrypt.hash("1609", 10);
  const owner = await prisma.user.create({
    data: { name: "Shift Test Owner", email: "shift-owner@bitbladi.dev", pinHash: ownerPinHash, role: "OWNER" },
  });
  await prisma.businessDay.create({ data: { openedById: owner.id } });

  const category = await prisma.category.create({ data: { name: "Shift Test Category" } });
  const chicken = await prisma.menuItem.create({
    data: { categoryId: category.id, name: "Shift Test Chicken", price: 500 },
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
    create: { key: "order_number", value: 80000 },
  });
  await prisma.counter.upsert({
    where: { key: "receipt_number" },
    update: {},
    create: { key: "receipt_number", value: 80000 },
  });
  await prisma.counter.upsert({
    where: { key: "bill_number" },
    update: {},
    create: { key: "bill_number", value: 0 },
  });
  await prisma.counter.upsert({
    where: { key: "shift_number" },
    update: {},
    create: { key: "shift_number", value: 0 },
  });

  const cashierList = [CASHIER1, CASHIER2, CASHIER3, CASHIER4, CASHIER5, CASHIER6];
  const [waiterLogin, [managerLogin, managerUser], cashierResults] = await Promise.all([
    login(WAITER),
    Promise.all([login(MANAGER), prisma.user.findUniqueOrThrow({ where: { email: MANAGER.email } })]),
    Promise.all(
      cashierList.map((cashier) =>
        Promise.all([login(cashier), prisma.user.findUniqueOrThrow({ where: { email: cashier.email } })])
      )
    ),
  ]);
  waiterToken = waiterLogin;
  manager = { token: managerLogin, id: managerUser.id };
  cashierList.forEach((cashier, i) => {
    const [token, user] = cashierResults[i]!;
    cashierTokens[cashier.email] = token;
    cashierIds[cashier.email] = user.id;
  });
// 30s was already tight (this file's own comment above calls it "consistently
// the slowest beforeAll in the suite") and assumed vitest's recently-changed-
// file-first ordering usually runs this file near the start of the run,
// before many other files' fixtures accumulate in the shared, never-reset-
// between-files test.db — every login here is an O(n) bcrypt-compare scan
// over *all* active users (findUserByPin has no index to look up by), so
// the cost grows with however many other files happened to run first. A
// change to any other test file's mtime can reorder this file later in the
// run and push it past 30s on a loaded machine — confirmed directly this
// session (a totally unrelated edit to two other test files' PIN constants
// was enough to trigger this timeout, which then cascaded into vitest
// skipping several files after it: orders/printer/kitchen). 90s gives real
// headroom regardless of where in the run order this file lands.
}, 90_000);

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

describe("Opening a shift", () => {
  it("rejects a waiter (only owner/manager/cashier open shifts)", async () => {
    const res = await request(app)
      .post("/api/v1/shifts")
      .set("Authorization", `Bearer ${waiterToken}`)
      .send({ openingCash: 1000 });
    expect(res.status).toBe(403);
  });

  it("lets a cashier open a shift, and refuses a second one while it's still open", async () => {
    const res = await request(app)
      .post("/api/v1/shifts")
      .set("Authorization", `Bearer ${cashierTokens[CASHIER1.email]}`)
      .send({ openingCash: 1000 });
    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe("OPEN");
    expect(res.body.data.openingCash).toBe("1000");

    const again = await request(app)
      .post("/api/v1/shifts")
      .set("Authorization", `Bearer ${cashierTokens[CASHIER1.email]}`)
      .send({ openingCash: 500 });
    expect(again.status).toBe(409);
  });

  it("GET /shifts/mine returns the cashier's own open shift", async () => {
    const res = await request(app)
      .get("/api/v1/shifts/mine")
      .set("Authorization", `Bearer ${cashierTokens[CASHIER1.email]}`);
    expect(res.status).toBe(200);
    expect(res.body.data.cashierId).toBe(cashierIds[CASHIER1.email]);
  });

  it("rejects a manager or owner opening a shift for themselves — running a till is cashier-only", async () => {
    const managerOpen = await request(app)
      .post("/api/v1/shifts")
      .set("Authorization", `Bearer ${manager.token}`)
      .send({ openingCash: 0 });
    expect(managerOpen.status).toBe(403);

    const managerMine = await request(app)
      .get("/api/v1/shifts/mine")
      .set("Authorization", `Bearer ${manager.token}`);
    expect(managerMine.status).toBe(403);
  });
});

describe("Balanced shift close", () => {
  it("blocks close until cash is counted, then closes cleanly once it matches", async () => {
    const mine = await request(app)
      .get("/api/v1/shifts/mine")
      .set("Authorization", `Bearer ${cashierTokens[CASHIER1.email]}`);
    const shiftId = mine.body.data.id as string;

    const tableId = await createTable("SHIFT-BAL-01");
    await sendOrder(tableId, 1);
    const bill = await openBill(cashierTokens[CASHIER1.email], tableId);
    await printBill(tableId);
    const paid = await pay(cashierTokens[CASHIER1.email], bill.id, 500, "shift-bal-01");
    expect(paid.status).toBe(201);

    const wrongCount = await request(app)
      .get(`/api/v1/shifts/${shiftId}/balance?cashCounted=1000`)
      .set("Authorization", `Bearer ${cashierTokens[CASHIER1.email]}`);
    expect(wrongCount.body.data.canCloseOrPrint).toBe(false);
    expect(wrongCount.body.data.expectedCash).toBe("1500.00");

    const closeAttempt = await request(app)
      .post(`/api/v1/shifts/${shiftId}/close`)
      .set("Authorization", `Bearer ${cashierTokens[CASHIER1.email]}`)
      .send({ cashCounted: 1000 });
    expect(closeAttempt.status).toBe(409);

    const closeOk = await request(app)
      .post(`/api/v1/shifts/${shiftId}/close`)
      .set("Authorization", `Bearer ${cashierTokens[CASHIER1.email]}`)
      .send({ cashCounted: 1500 });
    expect(closeOk.status).toBe(200);
    expect(closeOk.body.data.shift.status).toBe("CLOSED");
    expect(closeOk.body.data.shift.cashDifference).toBe("0");

    const reportBeforePrinter = await request(app)
      .get(`/api/v1/shifts/${shiftId}/report`)
      .set("Authorization", `Bearer ${cashierTokens[CASHIER1.email]}`);
    expect(reportBeforePrinter.status).toBe(200);
    expect(reportBeforePrinter.body.data.cashSales).toBe("500.00");
    expect(reportBeforePrinter.body.data.totalSales).toBe("500.00");
    expect(reportBeforePrinter.body.data.status).toBe("BALANCED");

    // Regression: /shifts/mine used to only ever return an OPEN shift, so
    // the report became unreachable from the cashier's own screen the
    // instant they closed it. It must fall back to the just-closed shift.
    const mineAfterClose = await request(app)
      .get("/api/v1/shifts/mine")
      .set("Authorization", `Bearer ${cashierTokens[CASHIER1.email]}`);
    expect(mineAfterClose.status).toBe(200);
    expect(mineAfterClose.body.data.id).toBe(shiftId);
    expect(mineAfterClose.body.data.status).toBe("CLOSED");
  });

  it("rejects report/report-print/report-pdf for a shift that isn't closed yet", async () => {
    const res = await request(app)
      .post("/api/v1/shifts")
      .set("Authorization", `Bearer ${cashierTokens[CASHIER6.email]}`)
      .send({ openingCash: 0 });
    const shiftId = res.body.data.id as string;

    const report = await request(app)
      .get(`/api/v1/shifts/${shiftId}/report`)
      .set("Authorization", `Bearer ${cashierTokens[CASHIER6.email]}`);
    expect(report.status).toBe(409);

    const printAttempt = await request(app)
      .post(`/api/v1/shifts/${shiftId}/report/print`)
      .set("Authorization", `Bearer ${cashierTokens[CASHIER6.email]}`);
    expect(printAttempt.status).toBe(409);
  });

  it("prints the final report once a printer is configured (a manager can view/print any cashier's report)", async () => {
    await prisma.printer.create({
      data: { name: "Shift Test Printer", type: "ALL", ip: "127.0.0.1", port: testPrinterPort },
    });

    // Reuses CASHIER6's still-open shift from the previous test.
    const mine = await request(app)
      .get("/api/v1/shifts/mine")
      .set("Authorization", `Bearer ${cashierTokens[CASHIER6.email]}`);
    const shiftId = mine.body.data.id as string;
    const closed = await request(app)
      .post(`/api/v1/shifts/${shiftId}/close`)
      .set("Authorization", `Bearer ${cashierTokens[CASHIER6.email]}`)
      .send({ cashCounted: 0 });
    expect(closed.status).toBe(200);

    const printed = await request(app)
      .post(`/api/v1/shifts/${shiftId}/report/print`)
      .set("Authorization", `Bearer ${manager.token}`);
    expect(printed.status).toBe(200);
    expect(printed.body.data.printResult.success).toBe(true);
    expect(printed.body.data.shift.reportPrintedAt).not.toBeNull();
  });
});

describe("Pending bills block the close", () => {
  it("reports the unresolved bill and refuses to close until it's resolved", async () => {
    const opened = await request(app)
      .post("/api/v1/shifts")
      .set("Authorization", `Bearer ${cashierTokens[CASHIER2.email]}`)
      .send({ openingCash: 200 });
    const shiftId = opened.body.data.id as string;

    const tableId = await createTable("SHIFT-PENDING-01");
    await sendOrder(tableId, 1);
    await openBill(cashierTokens[CASHIER2.email], tableId); // opened, never paid

    const balance = await request(app)
      .get(`/api/v1/shifts/${shiftId}/balance?cashCounted=200`)
      .set("Authorization", `Bearer ${cashierTokens[CASHIER2.email]}`);
    expect(balance.body.data.pendingBills).toHaveLength(1);
    expect(balance.body.data.pendingBills[0].paymentStatus).toBe("NOT_CONFIRMED");
    expect(balance.body.data.canCloseOrPrint).toBe(false);

    const pendingList = await request(app)
      .get(`/api/v1/shifts/${shiftId}/pending-bills`)
      .set("Authorization", `Bearer ${cashierTokens[CASHIER2.email]}`);
    expect(pendingList.status).toBe(200);
    expect(pendingList.body.data).toHaveLength(1);

    const closeAttempt = await request(app)
      .post(`/api/v1/shifts/${shiftId}/close`)
      .set("Authorization", `Bearer ${cashierTokens[CASHIER2.email]}`)
      .send({ cashCounted: 200 });
    expect(closeAttempt.status).toBe(409);
    expect(closeAttempt.body.error.message).toMatch(/pending/i);
  });
});

describe("Invalid payment records block the close", () => {
  it("flags a payment with a missing M-Pesa reference (defense in depth — the API itself already refuses to create one)", async () => {
    const opened = await request(app)
      .post("/api/v1/shifts")
      .set("Authorization", `Bearer ${cashierTokens[CASHIER4.email]}`)
      .send({ openingCash: 0 });
    const shiftId = opened.body.data.id as string;

    const tableId = await createTable("SHIFT-INVALID-01");
    await sendOrder(tableId, 1);
    const bill = await openBill(cashierTokens[CASHIER4.email], tableId);

    const mpesaMethod = await prisma.paymentMethod.findUniqueOrThrow({ where: { code: "MPESA" } });
    await prisma.payment.create({
      data: {
        billId: bill.id,
        methodId: mpesaMethod.id,
        amount: 500,
        cashierId: cashierIds[CASHIER4.email]!,
        reference: null,
      },
    });

    const balance = await request(app)
      .get(`/api/v1/shifts/${shiftId}/balance?cashCounted=0`)
      .set("Authorization", `Bearer ${cashierTokens[CASHIER4.email]}`);
    expect(balance.body.data.invalidPaymentsCount).toBe(1);
    expect(balance.body.data.canCloseOrPrint).toBe(false);
    expect(balance.body.data.blockReasons.join(" ")).toMatch(/invalid/i);
  });
});

describe("Ownership — a cashier can only act on their own shift", () => {
  it("blocks another cashier from viewing/closing it, but a manager can", async () => {
    const opened = await request(app)
      .post("/api/v1/shifts")
      .set("Authorization", `Bearer ${cashierTokens[CASHIER3.email]}`)
      .send({ openingCash: 0 });
    const shiftId = opened.body.data.id as string;

    const otherCashierView = await request(app)
      .get(`/api/v1/shifts/${shiftId}/balance`)
      .set("Authorization", `Bearer ${cashierTokens[CASHIER6.email]}`);
    expect(otherCashierView.status).toBe(403);

    const managerView = await request(app)
      .get(`/api/v1/shifts/${shiftId}/balance`)
      .set("Authorization", `Bearer ${manager.token}`);
    expect(managerView.status).toBe(200);
  });

  it("rejects a mismatched cash count for the owning cashier (they miscounted)", async () => {
    const mine = await request(app)
      .get("/api/v1/shifts/mine")
      .set("Authorization", `Bearer ${cashierTokens[CASHIER3.email]}`);
    const shiftId = mine.body.data.id as string;

    const closeAttempt = await request(app)
      .post(`/api/v1/shifts/${shiftId}/close`)
      .set("Authorization", `Bearer ${cashierTokens[CASHIER3.email]}`)
      .send({ cashCounted: 999 });
    expect(closeAttempt.status).toBe(409);
    expect(closeAttempt.body.error.message).toMatch(/difference/i);
  });
});

describe("Manager override-close", () => {
  it("requires a reason of at least 3 characters", async () => {
    const opened = await request(app)
      .post("/api/v1/shifts")
      .set("Authorization", `Bearer ${cashierTokens[CASHIER5.email]}`)
      .send({ openingCash: 0 });
    const shiftId = opened.body.data.id as string;

    const badReason = await request(app)
      .post(`/api/v1/shifts/${shiftId}/override-close`)
      .set("Authorization", `Bearer ${manager.token}`)
      .send({ reason: "no" });
    expect(badReason.status).toBe(400);
  });

  it("rejects a cashier trying to override-close (manager/owner only)", async () => {
    const mine = await request(app)
      .get("/api/v1/shifts/mine")
      .set("Authorization", `Bearer ${cashierTokens[CASHIER5.email]}`);
    const shiftId = mine.body.data.id as string;

    const res = await request(app)
      .post(`/api/v1/shifts/${shiftId}/override-close`)
      .set("Authorization", `Bearer ${cashierTokens[CASHIER5.email]}`)
      .send({ reason: "trying to self-override" });
    expect(res.status).toBe(403);
  });

  it("force-closes an unbalanced shift, records the override, and the report shows OVERRIDDEN", async () => {
    const mine = await request(app)
      .get("/api/v1/shifts/mine")
      .set("Authorization", `Bearer ${cashierTokens[CASHIER5.email]}`);
    const shiftId = mine.body.data.id as string;

    const tableId = await createTable("SHIFT-OVERRIDE-01");
    await sendOrder(tableId, 1);
    await openBill(cashierTokens[CASHIER5.email], tableId); // left unresolved on purpose

    const override = await request(app)
      .post(`/api/v1/shifts/${shiftId}/override-close`)
      .set("Authorization", `Bearer ${manager.token}`)
      .send({ cashCounted: 0, reason: "End of night — bill will be chased up tomorrow" });
    expect(override.status).toBe(200);
    expect(override.body.data.shift.status).toBe("CLOSED");
    expect(override.body.data.shift.isOverride).toBe(true);
    expect(override.body.data.shift.overrideByName).toBe("shift-manager");

    const auditRow = await prisma.auditLog.findFirst({
      where: { entityId: shiftId, action: "SHIFT_CLOSED_OVERRIDE" },
    });
    expect(auditRow).not.toBeNull();
    expect(auditRow!.userId).toBe(manager.id);
    const newValue = JSON.parse(auditRow!.newValue!);
    expect(newValue.reason).toBe("End of night — bill will be chased up tomorrow");
    expect(newValue.unresolvedPendingBills).toBe(1);

    const report = await request(app)
      .get(`/api/v1/shifts/${shiftId}/report`)
      .set("Authorization", `Bearer ${manager.token}`);
    expect(report.status).toBe(200);
    expect(report.body.data.status).toBe("OVERRIDDEN");
  });
});

describe("GET /api/v1/shifts (manager oversight)", () => {
  it("rejects a cashier (this is a manager/owner list of every shift)", async () => {
    const res = await request(app)
      .get("/api/v1/shifts")
      .set("Authorization", `Bearer ${cashierTokens[CASHIER1.email]}`);
    expect(res.status).toBe(403);
  });

  it("lets a manager list every shift, filterable by status", async () => {
    const res = await request(app)
      .get("/api/v1/shifts?status=CLOSED")
      .set("Authorization", `Bearer ${manager.token}`);
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBeGreaterThan(0);
    expect(res.body.data.every((s: { status: string }) => s.status === "CLOSED")).toBe(true);
  });
});
