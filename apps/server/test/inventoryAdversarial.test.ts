import { afterAll, beforeAll, describe, expect, it } from "vitest";
import bcrypt from "bcryptjs";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { ensureDefaultCategories } from "../src/services/inventoryService.js";

const app = createApp();

/**
 * Adversarial cover for the stock screens, written after a review of the
 * accountability feature found that its LIST endpoints disagreed with its
 * detail endpoint — every test had asserted through the detail one.
 *
 * The Stock page has no detail endpoint at all: it is built entirely on
 * GET /inventory/items and GET /inventory/categories, and the only "detail"
 * view of an item is the object a mutation hands back. So the equivalent
 * blind spot here is a mutation whose response is right while the list a
 * manager refreshes is wrong — which is what these assert against, every
 * time, rather than trusting the mutation's own answer.
 */

const MANAGER = { email: "inv-adv-manager@bitbladi.dev", pin: "290101" };
const WAITER = { email: "inv-adv-waiter@bitbladi.dev", pin: "2902" };

let managerToken: string;
let waiterToken: string;
let managerId: string;
let categories: Record<string, string> = {};

async function login(actor: { email: string; pin: string }) {
  const res = await request(app).post("/api/v1/auth/login").send(actor);
  return res.body.data.accessToken as string;
}

const unique = (name: string) => `ADV ${name} ${Math.random().toString(36).slice(2, 7)}`;

async function createItem(name: string, unit: string, categoryId: string, lowStockThreshold = 0) {
  const res = await request(app)
    .post("/api/v1/inventory/items")
    .set("Authorization", `Bearer ${managerToken}`)
    .send({ name, unit, categoryId, lowStockThreshold });
  expect(res.status).toBe(201);
  return res.body.data.id as string;
}

async function move(itemId: string, type: string, quantity: number, extra: Record<string, unknown> = {}) {
  return request(app)
    .post(`/api/v1/inventory/items/${itemId}/transactions`)
    .set("Authorization", `Bearer ${managerToken}`)
    .send({ type, quantity, ...extra });
}

/** What the manager's Stock page actually reads — never a mutation's own answer. */
async function fromList(itemId: string, includeInactive = false) {
  const res = await request(app)
    .get(`/api/v1/inventory/items${includeInactive ? "?includeInactive=true" : ""}`)
    .set("Authorization", `Bearer ${managerToken}`);
  expect(res.status).toBe(200);
  return res.body.data.find((i: { id: string }) => i.id === itemId);
}

async function onHand(itemId: string) {
  return Number((await fromList(itemId)).quantityOnHand);
}

/** The true balance, rebuilt from the movement ledger the manager can read. */
async function fromLedger(itemId: string) {
  const res = await request(app)
    .get(`/api/v1/inventory/transactions?itemId=${itemId}`)
    .set("Authorization", `Bearer ${managerToken}`);
  expect(res.status).toBe(200);
  return res.body.data as {
    type: string;
    quantity: string;
    note: string | null;
    recordedByName: string;
    createdAt: string;
  }[];
}

beforeAll(async () => {
  const [mh, wh] = await Promise.all([MANAGER, WAITER].map((p) => bcrypt.hash(p.pin, 10)));
  managerId = (
    await prisma.user.create({ data: { name: "Adv Manager", email: MANAGER.email, pinHash: mh!, role: "MANAGER" } })
  ).id;
  await prisma.user.create({ data: { name: "Adv Waiter", email: WAITER.email, pinHash: wh!, role: "WAITER" } });

  await ensureDefaultCategories();
  managerToken = await login(MANAGER);
  waiterToken = await login(WAITER);

  const list = await request(app).get("/api/v1/inventory/categories").set("Authorization", `Bearer ${managerToken}`);
  categories = Object.fromEntries(list.body.data.map((c: { name: string; id: string }) => [c.name, c.id]));
}, 90_000);

afterAll(async () => {
  // Stand this file's accounts down — an active account slows every login
  // in every later file (findUserByPin is an O(n) bcrypt scan).
  await prisma.user.updateMany({
    where: { email: { in: [MANAGER.email, WAITER.email] } },
    data: { isActive: false },
  });
  await prisma.$disconnect();
});

describe("The real restaurant arithmetic, read from the list every time", () => {
  it("Rice: 0 → receive 100 → use 20 → receive 50 → 130 kg", async () => {
    const rice = await createItem(unique("Rice"), "kg", categories["Grains & Dry Foods"]!);
    expect(await onHand(rice)).toBe(0);

    expect((await move(rice, "STOCK_IN", 100)).status).toBe(201);
    expect(await onHand(rice)).toBe(100);

    expect((await move(rice, "STOCK_OUT", 20)).status).toBe(201);
    expect(await onHand(rice)).toBe(80);

    // The second delivery must ADD, never replace.
    expect((await move(rice, "STOCK_IN", 50)).status).toBe(201);
    expect(await onHand(rice)).toBe(130);
  });

  it("Water: 100 bottles → use 30 → 70 → receive 50 → 120", async () => {
    const water = await createItem(unique("Water"), "bottle", categories["Drinks"]!);
    await move(water, "STOCK_IN", 100);
    expect(await onHand(water)).toBe(100);

    await move(water, "STOCK_OUT", 30);
    expect(await onHand(water)).toBe(70);

    await move(water, "STOCK_IN", 50);
    expect(await onHand(water)).toBe(120);
  });

  it("the ledger and the running total always tell the same story", async () => {
    const beef = await createItem(unique("Beef"), "kg", categories["Meat & Poultry"]!);
    await move(beef, "STOCK_IN", 40);
    await move(beef, "WASTAGE", 5, { note: "Spoiled" });
    await move(beef, "STOCK_IN", 10);
    await move(beef, "ADJUSTMENT", 3, { direction: "DECREASE", note: "Recount" });

    const balance = 40 - 5 + 10 - 3;
    expect(await onHand(beef)).toBe(balance);

    const ledger = await fromLedger(beef);
    expect(ledger).toHaveLength(4);
    // Every movement carries who did it and when — the audit requirement.
    for (const row of ledger) {
      expect(row.createdAt).toBeTruthy();
      expect(new Date(row.createdAt).getTime()).toBeGreaterThan(0);
    }
    const raw = await prisma.inventoryTransaction.findMany({ where: { inventoryItemId: beef } });
    expect(raw.every((r) => r.userId === managerId)).toBe(true);
  });
});

describe("What the mutation answers and what the list shows must agree", () => {
  it("after every kind of movement, the item returned and the item listed carry the same figures", async () => {
    const item = await createItem(unique("Agreement"), "kg", categories["Grains & Dry Foods"]!, 25);

    for (const [type, quantity, extra] of [
      ["STOCK_IN", 100, {}],
      ["STOCK_OUT", 30, {}],
      ["WASTAGE", 5, { note: "Spoiled" }],
      ["ADJUSTMENT", 10, { direction: "INCREASE" }],
      ["ADJUSTMENT", 4, { direction: "DECREASE" }],
    ] as const) {
      const res = await move(item, type, quantity, extra as Record<string, unknown>);
      expect(res.status).toBe(201);
      const listed = await fromList(item);
      // The number a manager sees on a refreshed Stock page must be the
      // same number the save handed back — this is the class of bug the
      // accountability review found, asserted directly.
      expect(listed.quantityOnHand).toBe(res.body.data.item.quantityOnHand);
      expect(listed.isLowStock).toBe(res.body.data.item.isLowStock);
      expect(listed.isOutOfStock).toBe(res.body.data.item.isOutOfStock);
      expect(listed.unit).toBe(res.body.data.item.unit);
      expect(listed.categoryName).toBe(res.body.data.item.categoryName);
    }

    expect(await onHand(item)).toBe(100 - 30 - 5 + 10 - 4);
  });

  it("a rename or recategorise shows the same on the list as in the response", async () => {
    const item = await createItem(unique("Renamed"), "kg", categories["Vegetables"]!);
    await move(item, "STOCK_IN", 8);

    const newName = unique("Renamed Again");
    const res = await request(app)
      .patch(`/api/v1/inventory/items/${item}`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ name: newName, unit: "piece", categoryId: categories["Drinks"] });
    expect(res.status).toBe(200);

    const listed = await fromList(item);
    expect(listed.name).toBe(res.body.data.name);
    expect(listed.unit).toBe(res.body.data.unit);
    expect(listed.categoryName).toBe(res.body.data.categoryName);
    // The count is never touched by a rename or a unit change.
    expect(Number(listed.quantityOnHand)).toBe(8);
  });
});

describe("Low stock is judged on the real current quantity", () => {
  it("120 against a threshold of 100 is not low; 99 is; 0 is low and out", async () => {
    const item = await createItem(unique("Threshold"), "kg", categories["Grains & Dry Foods"]!, 100);

    await move(item, "STOCK_IN", 120);
    let row = await fromList(item);
    expect(row.isLowStock).toBe(false);
    expect(row.isOutOfStock).toBe(false);

    await move(item, "STOCK_OUT", 21); // 99
    row = await fromList(item);
    expect(Number(row.quantityOnHand)).toBe(99);
    expect(row.isLowStock).toBe(true);
    expect(row.isOutOfStock).toBe(false);

    await move(item, "STOCK_OUT", 99); // 0
    row = await fromList(item);
    expect(row.isLowStock).toBe(true);
    expect(row.isOutOfStock).toBe(true);
  });

  it("raising the alert threshold re-judges the same quantity immediately", async () => {
    const item = await createItem(unique("Rethreshold"), "kg", categories["Grains & Dry Foods"]!, 10);
    await move(item, "STOCK_IN", 50);
    expect((await fromList(item)).isLowStock).toBe(false);

    const raised = await request(app)
      .patch(`/api/v1/inventory/items/${item}`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ lowStockThreshold: 80 });
    expect(raised.status).toBe(200);

    const row = await fromList(item);
    expect(Number(row.quantityOnHand)).toBe(50); // the count itself must not move
    expect(row.isLowStock).toBe(true);
  });
});

describe("Categories are a real relationship, not a label", () => {
  it("groups items under the category they were filed in, and the list carries it", async () => {
    const meat = categories["Meat & Poultry"]!;
    const drinks = categories["Drinks"]!;
    const goat = await createItem(unique("Goat Meat"), "kg", meat);
    const soda = await createItem(unique("Soda"), "bottle", drinks);

    const goatRow = await fromList(goat);
    const sodaRow = await fromList(soda);
    expect(goatRow.categoryId).toBe(meat);
    expect(goatRow.categoryName).toBe("Meat & Poultry");
    expect(sodaRow.categoryId).toBe(drinks);
    expect(sodaRow.categoryName).toBe("Drinks");
  });

  it("moving an item between categories keeps its quantity and its history", async () => {
    const item = await createItem(unique("Misfiled"), "kg", categories["Vegetables"]!);
    await move(item, "STOCK_IN", 25);

    const moved = await request(app)
      .patch(`/api/v1/inventory/items/${item}`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ categoryId: categories["Meat & Poultry"] });
    expect(moved.status).toBe(200);

    const row = await fromList(item);
    expect(row.categoryName).toBe("Meat & Poultry");
    expect(Number(row.quantityOnHand)).toBe(25);
    expect(await fromLedger(item)).toHaveLength(1);
  });

  it("refuses to file an item under a category that doesn't exist, orphaning nothing", async () => {
    const res = await request(app)
      .post("/api/v1/inventory/items")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ name: unique("Orphan"), unit: "kg", categoryId: "00000000-0000-0000-0000-000000000000", lowStockThreshold: 0 });
    expect(res.status).toBe(400);
  });

  it("seeding the default categories again creates no duplicates", async () => {
    const before = await request(app).get("/api/v1/inventory/categories").set("Authorization", `Bearer ${managerToken}`);
    await ensureDefaultCategories();
    await ensureDefaultCategories();
    const after = await request(app).get("/api/v1/inventory/categories").set("Authorization", `Bearer ${managerToken}`);
    expect(after.body.data.length).toBe(before.body.data.length);
    const names = after.body.data.map((c: { name: string }) => c.name);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe("Quantities that must be refused", () => {
  it("rejects zero and negative movements", async () => {
    const item = await createItem(unique("Guarded"), "kg", categories["Grains & Dry Foods"]!);
    await move(item, "STOCK_IN", 10);

    for (const quantity of [0, -5]) {
      const res = await move(item, "STOCK_IN", quantity);
      expect(res.status).toBe(400);
    }
    expect(await onHand(item)).toBe(10);
  });

  it("never lets a manual movement take stock below zero", async () => {
    const item = await createItem(unique("Floor"), "kg", categories["Grains & Dry Foods"]!);
    await move(item, "STOCK_IN", 10);

    const res = await move(item, "STOCK_OUT", 11);
    expect(res.status).toBe(400);
    expect(await onHand(item)).toBe(10);
  });

  it("refuses SALE and SALE_REVERSED as hand-recorded movements", async () => {
    const item = await createItem(unique("SaleType"), "kg", categories["Grains & Dry Foods"]!);
    for (const type of ["SALE", "SALE_REVERSED"]) {
      expect((await move(item, type, 1)).status).toBe(400);
    }
  });
});

describe("Deactivation keeps history without allowing new movements", () => {
  it("hides a deactivated item from the working list but keeps it and its history reachable", async () => {
    const item = await createItem(unique("Retired"), "kg", categories["Vegetables"]!);
    await move(item, "STOCK_IN", 12);

    const off = await request(app)
      .patch(`/api/v1/inventory/items/${item}`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ isActive: false });
    expect(off.status).toBe(200);

    // Gone from the day-to-day list...
    expect(await fromList(item)).toBeUndefined();
    // ...still there when asked for, with its count intact...
    const archived = await fromList(item, true);
    expect(archived.isActive).toBe(false);
    expect(Number(archived.quantityOnHand)).toBe(12);
    // ...and its movements are never lost.
    expect(await fromLedger(item)).toHaveLength(1);
  });

  it("refuses a stock movement against a deactivated item", async () => {
    const item = await createItem(unique("Frozen"), "kg", categories["Vegetables"]!);
    await move(item, "STOCK_IN", 5);
    await request(app)
      .patch(`/api/v1/inventory/items/${item}`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ isActive: false });

    const res = await move(item, "STOCK_IN", 5);
    expect(res.status).toBe(409);
    expect(Number((await fromList(item, true)).quantityOnHand)).toBe(5);
  });
});

describe("Concurrency: two movements at the same moment", () => {
  it("a delivery and a usage recorded together must not lose either", async () => {
    const item = await createItem(unique("Race"), "kg", categories["Grains & Dry Foods"]!);
    await move(item, "STOCK_IN", 100);
    expect(await onHand(item)).toBe(100);

    // Two people at two screens, at the same instant: +50 received, -20 used.
    const [a, b] = await Promise.all([move(item, "STOCK_IN", 50), move(item, "STOCK_OUT", 20)]);
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);

    // 100 + 50 - 20. Anything else means one of them silently overwrote
    // the other's figure, and the shelf no longer matches the books.
    expect(await onHand(item)).toBe(130);

    // The ledger recorded both, so the two must reconcile.
    const ledger = await fromLedger(item);
    const net = ledger.reduce(
      (sum, r) => sum + (r.type === "STOCK_IN" ? Number(r.quantity) : -Number(r.quantity)),
      0
    );
    expect(net).toBe(130);
  });

  it("several deliveries at once all land", async () => {
    const item = await createItem(unique("Rush"), "kg", categories["Grains & Dry Foods"]!);
    const results = await Promise.all([10, 20, 30, 40].map((q) => move(item, "STOCK_IN", q)));
    expect(results.every((r) => r.status === 201)).toBe(true);
    expect(await onHand(item)).toBe(100);
  });

  // SQLite refuses a second writer outright instead of making it wait
  // (Prisma P1008). Before lib/prisma.ts limited SQLite to one connection,
  // a burst like this lost most of its movements to 500s on every run.
  it("twelve movements at once all land, none lost to lock contention", async () => {
    const item = await createItem(unique("Burst"), "kg", categories["Grains & Dry Foods"]!);
    const quantities = Array.from({ length: 12 }, (_, i) => i + 1);
    const results = await Promise.all(quantities.map((q) => move(item, "STOCK_IN", q)));
    expect(results.map((r) => r.status)).toEqual(quantities.map(() => 201));
    expect(await onHand(item)).toBe(78);
    expect(await fromLedger(item)).toHaveLength(12);
  });
});

describe("Permissions and attribution", () => {
  it("a waiter can neither read nor move stock", async () => {
    const item = await createItem(unique("Private"), "kg", categories["Vegetables"]!);
    expect(
      (await request(app).get("/api/v1/inventory/items").set("Authorization", `Bearer ${waiterToken}`)).status
    ).toBe(403);
    expect(
      (
        await request(app)
          .post(`/api/v1/inventory/items/${item}/transactions`)
          .set("Authorization", `Bearer ${waiterToken}`)
          .send({ type: "STOCK_IN", quantity: 5 })
      ).status
    ).toBe(403);
  });

  it("every movement names the person who recorded it", async () => {
    const item = await createItem(unique("Attributed"), "kg", categories["Vegetables"]!);
    await move(item, "STOCK_IN", 7, { note: "Morning delivery" });

    const res = await request(app)
      .get(`/api/v1/inventory/transactions?itemId=${item}`)
      .set("Authorization", `Bearer ${managerToken}`);
    const row = res.body.data[0];
    expect(row.recordedByName).toBe("Adv Manager");
    expect(row.note).toBe("Morning delivery");
    expect(row.type).toBe("STOCK_IN");
  });
});
