import { afterAll, beforeAll, describe, expect, it } from "vitest";
import bcrypt from "bcryptjs";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";

const app = createApp();

// Distinct range — see printer.test.ts / vitest.config.ts for why test PINs
// must be unique across the whole suite (a collision silently authenticates
// as the wrong user, since findUserByPin returns the first bcrypt match
// over every active user in the shared, never-reset-between-files test.db).
const WAITER = { email: "inv-waiter@bitbladi.dev", pin: "1801" };
const MANAGER = { email: "inv-manager@bitbladi.dev", pin: "1802" };
const OWNER = { email: "inv-owner@bitbladi.dev", pin: "1803" };

let waiterToken: string;
let managerToken: string;
let ownerToken: string;

async function login(actor: { email: string; pin: string }) {
  const res = await request(app).post("/api/v1/auth/login").send(actor);
  return res.body.data.accessToken as string;
}

beforeAll(async () => {
  const waiterPinHash = await bcrypt.hash(WAITER.pin, 10);
  const managerPinHash = await bcrypt.hash(MANAGER.pin, 10);
  const ownerPinHash = await bcrypt.hash(OWNER.pin, 10);
  await prisma.user.create({ data: { name: "Inv Waiter", email: WAITER.email, pinHash: waiterPinHash, role: "WAITER" } });
  await prisma.user.create({ data: { name: "Inv Manager", email: MANAGER.email, pinHash: managerPinHash, role: "MANAGER" } });
  await prisma.user.create({ data: { name: "Inv Owner", email: OWNER.email, pinHash: ownerPinHash, role: "OWNER" } });

  waiterToken = await login(WAITER);
  managerToken = await login(MANAGER);
  ownerToken = await login(OWNER);
}, 60_000);

afterAll(async () => {
  await prisma.$disconnect();
});

describe("Inventory — access control", () => {
  it("rejects a waiter reading or writing inventory (MANAGE_INVENTORY is Owner/Manager only)", async () => {
    const list = await request(app).get("/api/v1/inventory/items").set("Authorization", `Bearer ${waiterToken}`);
    expect(list.status).toBe(403);

    const create = await request(app)
      .post("/api/v1/inventory/items")
      .set("Authorization", `Bearer ${waiterToken}`)
      .send({ name: "Should Not Exist", unit: "kg", lowStockThreshold: 5 });
    expect(create.status).toBe(403);
  });
});

describe("Inventory — items", () => {
  it("lets a manager create an item, rejects a duplicate name, and an owner can also manage it", async () => {
    const create = await request(app)
      .post("/api/v1/inventory/items")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ name: "Rice", unit: "kg", lowStockThreshold: 10 });
    expect(create.status).toBe(201);
    expect(create.body.data.quantityOnHand).toBe("0");
    expect(create.body.data.isActive).toBe(true);

    const duplicate = await request(app)
      .post("/api/v1/inventory/items")
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ name: "Rice", unit: "kg", lowStockThreshold: 10 });
    expect(duplicate.status).toBe(409);

    const list = await request(app).get("/api/v1/inventory/items").set("Authorization", `Bearer ${ownerToken}`);
    expect(list.status).toBe(200);
    expect(list.body.data.some((item: { name: string }) => item.name === "Rice")).toBe(true);
  });

  it("deactivating then recreating with the same name reactivates the original item instead of erroring", async () => {
    await request(app)
      .post("/api/v1/inventory/items")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ name: "Cooking Oil", unit: "litres", lowStockThreshold: 2 });
    const list1 = await request(app).get("/api/v1/inventory/items").set("Authorization", `Bearer ${managerToken}`);
    const item = list1.body.data.find((i: { name: string }) => i.name === "Cooking Oil");

    await request(app)
      .patch(`/api/v1/inventory/items/${item.id}`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ isActive: false });

    const recreated = await request(app)
      .post("/api/v1/inventory/items")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ name: "Cooking Oil", unit: "litres", lowStockThreshold: 3 });
    expect(recreated.status).toBe(201);
    expect(recreated.body.data.id).toBe(item.id); // same row reactivated, not a second one
    expect(recreated.body.data.isActive).toBe(true);
    expect(recreated.body.data.lowStockThreshold).toBe("3");
  });
});

describe("Inventory — stock transactions", () => {
  async function createItem(name: string, lowStockThreshold = 5) {
    const res = await request(app)
      .post("/api/v1/inventory/items")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ name, unit: "kg", lowStockThreshold });
    return res.body.data as { id: string; name: string };
  }

  it("STOCK_IN increases quantityOnHand, STOCK_OUT and WASTAGE decrease it", async () => {
    const item = await createItem("Flour");

    const stockIn = await request(app)
      .post(`/api/v1/inventory/items/${item.id}/transactions`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ type: "STOCK_IN", quantity: 50, note: "Delivery from supplier" });
    expect(stockIn.status).toBe(201);
    expect(stockIn.body.data.item.quantityOnHand).toBe("50");
    expect(stockIn.body.data.transaction.type).toBe("STOCK_IN");

    const stockOut = await request(app)
      .post(`/api/v1/inventory/items/${item.id}/transactions`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ type: "STOCK_OUT", quantity: 20 });
    expect(stockOut.status).toBe(201);
    expect(stockOut.body.data.item.quantityOnHand).toBe("30");

    const wastage = await request(app)
      .post(`/api/v1/inventory/items/${item.id}/transactions`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ type: "WASTAGE", quantity: 5, note: "Spoiled" });
    expect(wastage.status).toBe(201);
    expect(wastage.body.data.item.quantityOnHand).toBe("25");
  });

  it("ADJUSTMENT respects direction (INCREASE vs DECREASE)", async () => {
    const item = await createItem("Sugar");
    await request(app)
      .post(`/api/v1/inventory/items/${item.id}/transactions`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ type: "STOCK_IN", quantity: 10 });

    const increase = await request(app)
      .post(`/api/v1/inventory/items/${item.id}/transactions`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ type: "ADJUSTMENT", quantity: 3, direction: "INCREASE", note: "Recount found more" });
    expect(increase.body.data.item.quantityOnHand).toBe("13");

    const decrease = await request(app)
      .post(`/api/v1/inventory/items/${item.id}/transactions`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ type: "ADJUSTMENT", quantity: 5, direction: "DECREASE", note: "Recount found less" });
    expect(decrease.body.data.item.quantityOnHand).toBe("8");
  });

  it("rejects a transaction that would take stock below zero", async () => {
    const item = await createItem("Salt");
    await request(app)
      .post(`/api/v1/inventory/items/${item.id}/transactions`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ type: "STOCK_IN", quantity: 5 });

    const overdraw = await request(app)
      .post(`/api/v1/inventory/items/${item.id}/transactions`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ type: "STOCK_OUT", quantity: 10 });
    expect(overdraw.status).toBe(400);

    // Confirms the rejected transaction was never applied.
    const list = await request(app).get("/api/v1/inventory/items").set("Authorization", `Bearer ${managerToken}`);
    const salt = list.body.data.find((i: { name: string }) => i.name === "Salt");
    expect(salt.quantityOnHand).toBe("5");
  });

  it("marks isLowStock once quantityOnHand drops to or below the threshold, and lists the transaction in history", async () => {
    const item = await createItem("Charcoal", 10);
    await request(app)
      .post(`/api/v1/inventory/items/${item.id}/transactions`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ type: "STOCK_IN", quantity: 12 });

    const beforeLow = await request(app).get("/api/v1/inventory/items").set("Authorization", `Bearer ${managerToken}`);
    expect(beforeLow.body.data.find((i: { name: string }) => i.name === "Charcoal").isLowStock).toBe(false);

    await request(app)
      .post(`/api/v1/inventory/items/${item.id}/transactions`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ type: "STOCK_OUT", quantity: 3 });

    const afterLow = await request(app).get("/api/v1/inventory/items").set("Authorization", `Bearer ${managerToken}`);
    expect(afterLow.body.data.find((i: { name: string }) => i.name === "Charcoal").isLowStock).toBe(true);

    const history = await request(app)
      .get(`/api/v1/inventory/transactions?itemId=${item.id}`)
      .set("Authorization", `Bearer ${managerToken}`);
    expect(history.status).toBe(200);
    expect(history.body.data).toHaveLength(2);
    expect(history.body.data[0].recordedByName).toBe("Inv Manager");
  });

  it("rejects recording a transaction against a deactivated item", async () => {
    const item = await createItem("Deactivated Item");
    await request(app)
      .patch(`/api/v1/inventory/items/${item.id}`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ isActive: false });

    const res = await request(app)
      .post(`/api/v1/inventory/items/${item.id}/transactions`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ type: "STOCK_IN", quantity: 1 });
    expect(res.status).toBe(409);
  });
});
