import { afterAll, beforeAll, describe, expect, it } from "vitest";
import bcrypt from "bcryptjs";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";

const app = createApp();

const WAITER = { email: "orders-waiter@bitbladi.dev", pin: "1101" };
const KITCHEN_STAFF = { email: "orders-kitchen@bitbladi.dev", pin: "1102" };

let waiterToken: string;
let kitchenToken: string;
let tableId: string;
let chickenId: string;
let sodaId: string;

beforeAll(async () => {
  const waiterPinHash = await bcrypt.hash(WAITER.pin, 10);
  const kitchenPinHash = await bcrypt.hash(KITCHEN_STAFF.pin, 10);
  const ownerPinHash = await bcrypt.hash("1103", 10);
  await prisma.user.create({
    data: { name: "Test Waiter", email: WAITER.email, pinHash: waiterPinHash, role: "WAITER" },
  });
  await prisma.user.create({
    data: { name: "Test Kitchen", email: KITCHEN_STAFF.email, pinHash: kitchenPinHash, role: "KITCHEN" },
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
  const kitchenLogin = await request(app).post("/api/v1/auth/login").send(KITCHEN_STAFF);
  kitchenToken = kitchenLogin.body.data.accessToken;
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

  it("rejects a kitchen-role user (tables aren't kitchen-facing)", async () => {
    const res = await request(app).get("/api/v1/tables").set("Authorization", `Bearer ${kitchenToken}`);
    expect(res.status).toBe(403);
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
  it("rejects a kitchen-role user", async () => {
    const res = await request(app)
      .post("/api/v1/orders")
      .set("Authorization", `Bearer ${kitchenToken}`)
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
