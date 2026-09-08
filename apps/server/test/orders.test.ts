import { afterAll, beforeAll, describe, expect, it } from "vitest";
import bcrypt from "bcryptjs";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";

const app = createApp();

const WAITER = { email: "orders-waiter@bitbladi.dev", pin: "1101" };
// Stands in for "a real role that CREATE_ORDER rejects" (ROLE_PERMISSIONS.CREATE_ORDER
// is OWNER/MANAGER/WAITER only) — previously this used a fictional "KITCHEN" role/login
// that has never existed in the system (no KITCHEN role, no seed PIN for one; the
// kitchen only ever receives a printed KOT, see README "Post-launch changes",
// product decision 2026-09-03). Removed as dead/misleading test data (§3 audit,
// 2026-09-07) — a CASHIER exercises the same "wrong role gets 403" path for real.
const CASHIER_STAFF = { email: "orders-cashier@bitbladi.dev", pin: "1102" };

let waiterToken: string;
let cashierToken: string;
let tableId: string;
let chickenId: string;
let sodaId: string;

beforeAll(async () => {
  const waiterPinHash = await bcrypt.hash(WAITER.pin, 10);
  const cashierPinHash = await bcrypt.hash(CASHIER_STAFF.pin, 10);
  const ownerPinHash = await bcrypt.hash("1103", 10);
  await prisma.user.create({
    data: { name: "Test Waiter", email: WAITER.email, pinHash: waiterPinHash, role: "WAITER" },
  });
  await prisma.user.create({
    data: { name: "Test Cashier", email: CASHIER_STAFF.email, pinHash: cashierPinHash, role: "CASHIER" },
  });

  const owner = await prisma.user.create({
    data: { name: "Test Owner", email: "orders-owner@bitbladi.dev", pinHash: ownerPinHash, role: "OWNER" },
  });
  await prisma.businessDay.create({ data: { openedById: owner.id } });

  const table = await prisma.restaurantTable.create({ data: { number: "TEST-01", capacity: 4 } });
  tableId = table.id;

  const category = await prisma.category.create({ data: { name: "Test Category" } });
  const chicken = await prisma.menuItem.create({
    data: { categoryId: category.id, name: "Chicken", price: 500 },
  });
  const soda = await prisma.menuItem.create({
    data: { categoryId: category.id, name: "Soda", price: 100, isAvailable: false },
  });
  chickenId = chicken.id;
  sodaId = soda.id;

  await prisma.counter.upsert({
    where: { key: "order_number" },
    update: {},
    create: { key: "order_number", value: 9000 },
  });

  const waiterLogin = await request(app).post("/api/v1/auth/login").send(WAITER);
  waiterToken = waiterLogin.body.data.accessToken;
  const cashierLogin = await request(app).post("/api/v1/auth/login").send(CASHIER_STAFF);
  cashierToken = cashierLogin.body.data.accessToken;
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("GET /api/v1/menu", () => {
  it("is reachable without authentication", async () => {
    const res = await request(app).get("/api/v1/menu");
    expect(res.status).toBe(200);
    const category = res.body.data.find((c: { name: string }) => c.name === "Test Category");
    expect(category.items.map((i: { name: string }) => i.name)).toContain("Chicken");
  });
});

describe("GET /api/v1/tables", () => {
  it("rejects an unauthenticated request", async () => {
    const res = await request(app).get("/api/v1/tables");
    expect(res.status).toBe(401);
  });

  it("lists tables for a waiter", async () => {
    const res = await request(app).get("/api/v1/tables").set("Authorization", `Bearer ${waiterToken}`);
    expect(res.status).toBe(200);
    const table = res.body.data.find((t: { id: string }) => t.id === tableId);
    expect(table.status).toBe("AVAILABLE");
    expect(table.activeSession).toBeNull();
  });
});

describe("POST /api/v1/orders", () => {
  it("rejects a cashier (CREATE_ORDER is OWNER/MANAGER/WAITER only)", async () => {
    const res = await request(app)
      .post("/api/v1/orders")
      .set("Authorization", `Bearer ${cashierToken}`)
      .send({ tableId, items: [{ menuItemId: chickenId, quantity: 1 }] });
    expect(res.status).toBe(403);
  });

  it("rejects an unavailable menu item", async () => {
    const res = await request(app)
      .post("/api/v1/orders")
      .set("Authorization", `Bearer ${waiterToken}`)
      .send({ tableId, items: [{ menuItemId: sodaId, quantity: 1 }] });
    expect(res.status).toBe(400);
  });

  it("rejects an empty item list", async () => {
    const res = await request(app)
      .post("/api/v1/orders")
      .set("Authorization", `Bearer ${waiterToken}`)
      .send({ tableId, items: [] });
    expect(res.status).toBe(400);
  });

  it("creates an order, generates a KOT, and occupies the table", async () => {
    const res = await request(app)
      .post("/api/v1/orders")
      .set("Authorization", `Bearer ${waiterToken}`)
      .send({ tableId, items: [{ menuItemId: chickenId, quantity: 2, notes: "no salt" }] });

    expect(res.status).toBe(201);
    expect(res.body.data.order.status).toBe("SUBMITTED");
    expect(res.body.data.order.total).toBe("1000");
    expect(res.body.data.order.items[0]).toMatchObject({ name: "Chicken", quantity: 2, notes: "no salt" });
    expect(res.body.data.table.status).toBe("OCCUPIED");
    expect(res.body.data.table.activeSession.orders).toHaveLength(1);

    const kitchenOrder = await prisma.kitchenOrder.findUnique({
      where: { orderId: res.body.data.order.id },
      include: { items: true },
    });
    expect(kitchenOrder?.status).toBe("NEW");
    expect(kitchenOrder?.items).toHaveLength(1);
    expect(kitchenOrder?.items[0]).toMatchObject({ name: "Chicken", quantity: 2 });

    const table = await prisma.restaurantTable.findUnique({ where: { id: tableId } });
    expect(table?.status).toBe("OCCUPIED");
  });

  it("adds a second round to the same open session instead of opening a new one", async () => {
    const before = await prisma.tableSession.findMany({ where: { tableId, closedAt: null } });
    expect(before).toHaveLength(1);

    const res = await request(app)
      .post("/api/v1/orders")
      .set("Authorization", `Bearer ${waiterToken}`)
      .send({ tableId, items: [{ menuItemId: chickenId, quantity: 1 }] });

    expect(res.status).toBe(201);
    expect(res.body.data.table.activeSession.orders).toHaveLength(2);

    const after = await prisma.tableSession.findMany({ where: { tableId, closedAt: null } });
    expect(after).toHaveLength(1);
    expect(after[0]!.id).toBe(before[0]!.id);
  });

  it("rejects orders when no business day is open", async () => {
    await prisma.businessDay.updateMany({ where: { isClosed: false }, data: { isClosed: true } });

    const res = await request(app)
      .post("/api/v1/orders")
      .set("Authorization", `Bearer ${waiterToken}`)
      .send({ tableId, items: [{ menuItemId: chickenId, quantity: 1 }] });

    expect(res.status).toBe(409);
  });
});

describe("Concurrency — two waiters racing for the same available table (§22 audit)", () => {
  it("both orders land on exactly one TableSession, never two", async () => {
    const owner = await prisma.user.findFirstOrThrow({ where: { role: "OWNER" } });
    await prisma.businessDay.updateMany({ where: { isClosed: false }, data: { isClosed: true } });
    await prisma.businessDay.create({ data: { openedById: owner.id } });

    const raceTable = await prisma.restaurantTable.create({ data: { number: "RACE-01", capacity: 4 } });

    // Fired truly concurrently (not awaited one at a time) — this is the
    // actual scenario §22 asks about: two waiters both tap "Send Order" for
    // the same AVAILABLE table at the same instant. createAndSendOrder now
    // runs Serializable on Postgres for exactly this race (see its own doc
    // comment) — SQLite has no distinct Serializable level to opt into
    // (Prisma treats it as a no-op there), but SQLite's single-writer model
    // already serializes concurrent transactions globally, so this test
    // proves the invariant holds today; it cannot exercise the
    // Postgres-specific isolation path without a live Postgres instance,
    // which this environment doesn't have (see README "Known environment
    // gaps") — that half is implemented but honestly unverified.
    const [first, second] = await Promise.all([
      request(app)
        .post("/api/v1/orders")
        .set("Authorization", `Bearer ${waiterToken}`)
        .send({ tableId: raceTable.id, items: [{ menuItemId: chickenId, quantity: 1 }] }),
      request(app)
        .post("/api/v1/orders")
        .set("Authorization", `Bearer ${waiterToken}`)
        .send({ tableId: raceTable.id, items: [{ menuItemId: chickenId, quantity: 1 }] }),
    ]);

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(first.body.data.order.id).not.toBe(second.body.data.order.id);

    const sessions = await prisma.tableSession.findMany({ where: { tableId: raceTable.id, closedAt: null } });
    expect(sessions).toHaveLength(1);

    const table = await prisma.restaurantTable.findUniqueOrThrow({ where: { id: raceTable.id } });
    expect(table.status).toBe("OCCUPIED");
  });
});

describe("Order idempotency (§ Order idempotency gap-rectification, 2026-09-07)", () => {
  beforeAll(async () => {
    // Defensive — an open business day is required to create an order at
    // all; don't depend on a previous describe block leaving one open.
    const open = await prisma.businessDay.findFirst({ where: { isClosed: false } });
    if (!open) {
      const owner = await prisma.user.findFirstOrThrow({ where: { role: "OWNER" } });
      await prisma.businessDay.create({ data: { openedById: owner.id } });
    }
  });

  it("a single request with a key creates exactly one order", async () => {
    const table = await prisma.restaurantTable.create({ data: { number: "IDEMP-01", capacity: 4 } });
    const key = `idem-single-${table.id}`;

    const res = await request(app)
      .post("/api/v1/orders")
      .set("Authorization", `Bearer ${waiterToken}`)
      .send({ tableId: table.id, items: [{ menuItemId: chickenId, quantity: 1 }], idempotencyKey: key });

    expect(res.status).toBe(201);
    const orders = await prisma.order.findMany({ where: { idempotencyKey: key } });
    expect(orders).toHaveLength(1);
  });

  it("replaying the same key sequentially (e.g. a client retry) returns the original order, not a new one", async () => {
    const table = await prisma.restaurantTable.create({ data: { number: "IDEMP-02", capacity: 4 } });
    const key = `idem-sequential-${table.id}`;
    const body = { tableId: table.id, items: [{ menuItemId: chickenId, quantity: 1 }], idempotencyKey: key };

    const first = await request(app).post("/api/v1/orders").set("Authorization", `Bearer ${waiterToken}`).send(body);
    const second = await request(app).post("/api/v1/orders").set("Authorization", `Bearer ${waiterToken}`).send(body);

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.body.data.order.id).toBe(first.body.data.order.id);

    const orders = await prisma.order.findMany({ where: { idempotencyKey: key } });
    expect(orders).toHaveLength(1);
    // No duplicate KOT either — a replay must not double-print or re-fire realtime events.
    const kitchenOrders = await prisma.kitchenOrder.findMany({ where: { orderId: first.body.data.order.id } });
    expect(kitchenOrders).toHaveLength(1);
  });

  it("replaying the same key concurrently (network-retry style) still creates only one order", async () => {
    const table = await prisma.restaurantTable.create({ data: { number: "IDEMP-03", capacity: 4 } });
    const key = `idem-concurrent-${table.id}`;
    const body = { tableId: table.id, items: [{ menuItemId: chickenId, quantity: 1 }], idempotencyKey: key };

    const [first, second] = await Promise.all([
      request(app).post("/api/v1/orders").set("Authorization", `Bearer ${waiterToken}`).send(body),
      request(app).post("/api/v1/orders").set("Authorization", `Bearer ${waiterToken}`).send(body),
    ]);

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(first.body.data.order.id).toBe(second.body.data.order.id);

    const orders = await prisma.order.findMany({ where: { idempotencyKey: key } });
    expect(orders).toHaveLength(1);
  });

  it("different idempotency keys on the same table create two distinct orders", async () => {
    const table = await prisma.restaurantTable.create({ data: { number: "IDEMP-04", capacity: 4 } });

    const first = await request(app)
      .post("/api/v1/orders")
      .set("Authorization", `Bearer ${waiterToken}`)
      .send({
        tableId: table.id,
        items: [{ menuItemId: chickenId, quantity: 1 }],
        idempotencyKey: `idem-a-${table.id}`,
      });
    const second = await request(app)
      .post("/api/v1/orders")
      .set("Authorization", `Bearer ${waiterToken}`)
      .send({
        tableId: table.id,
        items: [{ menuItemId: chickenId, quantity: 1 }],
        idempotencyKey: `idem-b-${table.id}`,
      });

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(first.body.data.order.id).not.toBe(second.body.data.order.id);

    const session = await prisma.tableSession.findFirstOrThrow({ where: { tableId: table.id, closedAt: null } });
    const ordersOnSession = await prisma.order.findMany({ where: { tableSessionId: session.id } });
    expect(ordersOnSession).toHaveLength(2);
  });

  it("a request with no idempotency key still works (backward compatible)", async () => {
    const table = await prisma.restaurantTable.create({ data: { number: "IDEMP-05", capacity: 4 } });
    const res = await request(app)
      .post("/api/v1/orders")
      .set("Authorization", `Bearer ${waiterToken}`)
      .send({ tableId: table.id, items: [{ menuItemId: chickenId, quantity: 1 }] });
    expect(res.status).toBe(201);
    expect(res.body.data.order.id).toBeTruthy();
  });

  it("multiple waiters (Manager/Owner also carry CREATE_ORDER) can independently order on different tables using their own keys", async () => {
    const tableA = await prisma.restaurantTable.create({ data: { number: "IDEMP-06A", capacity: 4 } });
    const tableB = await prisma.restaurantTable.create({ data: { number: "IDEMP-06B", capacity: 4 } });

    const [resA, resB] = await Promise.all([
      request(app)
        .post("/api/v1/orders")
        .set("Authorization", `Bearer ${waiterToken}`)
        .send({
          tableId: tableA.id,
          items: [{ menuItemId: chickenId, quantity: 1 }],
          idempotencyKey: `idem-multi-a-${tableA.id}`,
        }),
      request(app)
        .post("/api/v1/orders")
        .set("Authorization", `Bearer ${waiterToken}`)
        .send({
          tableId: tableB.id,
          items: [{ menuItemId: chickenId, quantity: 1 }],
          idempotencyKey: `idem-multi-b-${tableB.id}`,
        }),
    ]);

    expect(resA.status).toBe(201);
    expect(resB.status).toBe(201);
    expect(resA.body.data.order.id).not.toBe(resB.body.data.order.id);
  });
});
