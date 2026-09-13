import net from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import bcrypt from "bcryptjs";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";

const app = createApp();

// A real local TCP listener standing in for the physical printer — printing
// now does a genuine ESC/POS network write (§ real printing, product
// decision 2026-09-07), so "succeeds once configured" has to point at
// something actually listening, not a fake LAN IP.
let testPrinterServer: net.Server;
let testPrinterPort: number;

// The kitchen has no screen or account (§7) — the only kitchen-order
// endpoint left is the waiter's retry action for a KOT that failed to
// print. This suite exercises that endpoint only.
const WAITER = { email: "kitchen-waiter@bitbladi.dev", pin: "1201" };
const CASHIER = { email: "kitchen-cashier@bitbladi.dev", pin: "1202" };

let waiterToken: string;
let cashierToken: string;
let tableId: string;
let chickenId: string;

async function sendOrder(quantity = 1) {
  const res = await request(app)
    .post("/api/v1/orders")
    .set("Authorization", `Bearer ${waiterToken}`)
    .send({ tableId, items: [{ menuItemId: chickenId, quantity }] });
  return res.body.data;
}

beforeAll(async () => {
  // This file's early tests assert the KOT-print-failure path, which
  // requires no enabled printer to exist yet. The test.db is shared
  // across all test files in this run, so another file (e.g.
  // printer.test.ts) may have already created one — clear the slate
  // instead of relying on execution order.
  await prisma.printer.deleteMany({});

  const waiterPinHash = await bcrypt.hash(WAITER.pin, 10);
  const cashierPinHash = await bcrypt.hash(CASHIER.pin, 10);
  const ownerPinHash = await bcrypt.hash("1203", 10);
  await prisma.user.create({
    data: { name: "Kitchen Test Waiter", email: WAITER.email, pinHash: waiterPinHash, role: "WAITER" },
  });
  await prisma.user.create({
    data: { name: "Kitchen Test Cashier", email: CASHIER.email, pinHash: cashierPinHash, role: "CASHIER" },
  });
  const owner = await prisma.user.create({
    data: { name: "Kitchen Test Owner", email: "kitchen-owner@bitbladi.dev", pinHash: ownerPinHash, role: "OWNER" },
  });
  await prisma.businessDay.create({ data: { openedById: owner.id } });

  const table = await prisma.restaurantTable.create({ data: { number: "KTEST-01", capacity: 4 } });
  tableId = table.id;
  const category = await prisma.category.create({ data: { name: "Kitchen Test Category" } });
  const chicken = await prisma.menuItem.create({
    data: { categoryId: category.id, name: "Test Chicken", price: 500 },
  });
  chickenId = chicken.id;

  await prisma.counter.upsert({
    where: { key: "order_number" },
    update: {},
    create: { key: "order_number", value: 9500 },
  });

  waiterToken = (await request(app).post("/api/v1/auth/login").send(WAITER)).body.data.accessToken;
  cashierToken = (await request(app).post("/api/v1/auth/login").send(CASHIER)).body.data.accessToken;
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

describe("POST /api/v1/kitchen/orders/:id/retry-print", () => {
  it("rejects a cashier (only OWNER/MANAGER/WAITER may retry a KOT print)", async () => {
    const created = await sendOrder(1);
    const kitchenOrderId = await prisma.kitchenOrder
      .findUniqueOrThrow({ where: { orderId: created.order.id } })
      .then((k) => k.id);

    const res = await request(app)
      .post(`/api/v1/kitchen/orders/${kitchenOrderId}/retry-print`)
      .set("Authorization", `Bearer ${cashierToken}`);
    expect(res.status).toBe(403);
  });

  it("404s for a kitchen order that doesn't exist", async () => {
    const res = await request(app)
      .post("/api/v1/kitchen/orders/does-not-exist/retry-print")
      .set("Authorization", `Bearer ${waiterToken}`);
    expect(res.status).toBe(404);
  });

  it("reports failure again with no printer configured, and audits both the original and retry failures distinctly", async () => {
    const created = await sendOrder(2);
    const kitchenOrderId = await prisma.kitchenOrder
      .findUniqueOrThrow({ where: { orderId: created.order.id } })
      .then((k) => k.id);

    // The initial SEND ORDER print attempt (no printer yet) is itself audited.
    const initialFailureLog = await prisma.auditLog.findFirst({
      where: { entityId: kitchenOrderId, action: "KOT_PRINT_FAILED" },
    });
    expect(initialFailureLog).not.toBeNull();

    const res = await request(app)
      .post(`/api/v1/kitchen/orders/${kitchenOrderId}/retry-print`)
      .set("Authorization", `Bearer ${waiterToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      orderId: created.order.id,
      tableNumber: "KTEST-01",
      waiterName: "Kitchen Test Waiter",
      printedAt: null,
    });
    expect(res.body.data.printFailedAt).not.toBeNull();
    // Regression check: the actual reason must reach the client response,
    // not just the audit log — a generic "KOT PRINT FAILED" with no cause
    // is what made every failure look identical to whoever hit Retry.
    // The message names the roles that would fix it — updated 2026-09-13
    // when BILL was added, so "configure a printer" stopped being a dead
    // end for someone who does not know which role to pick.
    expect(res.body.data.printFailReason).toContain("No printer is configured for kitchen tickets");
    expect(res.body.data.printFailReason).toContain("KOT, BILL or ALL");
    expect(res.body.data.items).toEqual([{ name: "Test Chicken", quantity: 2, notes: null }]);

    // Retry failure is audited too — same action, one row per attempt.
    const failureLogs = await prisma.auditLog.findMany({
      where: { entityId: kitchenOrderId, action: "KOT_PRINT_FAILED" },
    });
    expect(failureLogs.length).toBeGreaterThanOrEqual(2);
  });

  it("succeeds once a kitchen printer is configured, and distinguishes the original KOT_PRINTED from a KOT_REPRINTED retry", async () => {
    testPrinterServer = net.createServer((socket) => socket.resume());
    await new Promise<void>((resolve) => testPrinterServer.listen(0, "127.0.0.1", () => resolve()));
    const address = testPrinterServer.address();
    if (address === null || typeof address === "string") throw new Error("expected an AddressInfo");
    testPrinterPort = address.port;

    await prisma.printer.create({
      data: { name: "Kitchen Printer 1", type: "ALL", ip: "127.0.0.1", port: testPrinterPort },
    });

    const created = await sendOrder(1);
    const kitchenOrderId = await prisma.kitchenOrder
      .findUniqueOrThrow({ where: { orderId: created.order.id } })
      .then((k) => k.id);

    // The order itself already attempted a print on submit; once a printer
    // exists that first attempt should have already succeeded.
    const beforeRetry = await prisma.kitchenOrder.findUniqueOrThrow({ where: { id: kitchenOrderId } });
    expect(beforeRetry.printedAt).not.toBeNull();

    const initialPrintLog = await prisma.auditLog.findFirst({
      where: { entityId: kitchenOrderId, action: "KOT_PRINTED" },
    });
    expect(initialPrintLog).not.toBeNull();

    const res = await request(app)
      .post(`/api/v1/kitchen/orders/${kitchenOrderId}/retry-print`)
      .set("Authorization", `Bearer ${waiterToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data.printedAt).not.toBeNull();

    // A successful manual retry is audited as KOT_REPRINTED, distinct from
    // the original KOT_PRINTED entry above.
    const reprintLog = await prisma.auditLog.findFirst({
      where: { entityId: kitchenOrderId, action: "KOT_REPRINTED" },
    });
    expect(reprintLog).not.toBeNull();
  });
});
