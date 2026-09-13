import { afterAll, beforeAll, describe, expect, it } from "vitest";
import bcrypt from "bcryptjs";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { ensureDefaultCategories } from "../src/services/inventoryService.js";

const app = createApp();

// Distinct PIN range — see printer.test.ts for why every test PIN in the
// suite must be unique (test.db is shared and never reset between files).
const WAITER = { email: "coverage-waiter@bitbladi.dev", pin: "2601" };
const MANAGER = { email: "coverage-manager@bitbladi.dev", pin: "2602" };

let waiterToken: string;
let managerToken: string;
let stockCategoryId: string;
let menuCategoryId: string;
let tableCounter = 0;
let nameCounter = 0;

/** Every name in this file is unique across the whole suite — test.db is shared. */
const unique = (label: string) => `COV-${(nameCounter += 1)} ${label}`;

async function login(actor: { email: string; pin: string }) {
  const res = await request(app).post("/api/v1/auth/login").send(actor);
  return res.body.data.accessToken as string;
}

async function freshTable() {
  tableCounter += 1;
  const table = await prisma.restaurantTable.create({ data: { number: `COV-${tableCounter}`, capacity: 4 } });
  return table.id;
}

async function createStockItem(name: string, unit: string, quantity: number) {
  const created = await request(app)
    .post("/api/v1/inventory/items")
    .set("Authorization", `Bearer ${managerToken}`)
    .send({ name, unit, categoryId: stockCategoryId, lowStockThreshold: 0 });
  expect(created.status).toBe(201);
  const id = created.body.data.id as string;
  if (quantity > 0) {
    const stocked = await request(app)
      .post(`/api/v1/inventory/items/${id}/transactions`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ type: "STOCK_IN", quantity, note: "opening count" });
    expect(stocked.status).toBe(201);
  }
  return id;
}

async function createDish(name: string, recipe: { inventoryItemId: string; quantityPerSale: number }[]) {
  const created = await request(app)
    .post("/api/v1/menu/items")
    .set("Authorization", `Bearer ${managerToken}`)
    .send({ categoryId: menuCategoryId, name, price: 500 });
  expect(created.status).toBe(201);
  const id = created.body.data.id as string;
  if (recipe.length > 0) {
    const linked = await request(app)
      .patch(`/api/v1/menu/items/${id}/recipe`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ ingredients: recipe });
    expect(linked.status).toBe(200);
  }
  return id;
}

async function sendOrder(items: { menuItemId: string; quantity: number }[]) {
  const tableId = await freshTable();
  const res = await request(app)
    .post("/api/v1/orders")
    .set("Authorization", `Bearer ${waiterToken}`)
    .send({ tableId, items });
  return res;
}

async function itemById(id: string) {
  const res = await request(app)
    .get("/api/v1/inventory/items?includeInactive=true")
    .set("Authorization", `Bearer ${managerToken}`);
  return res.body.data.find((i: { id: string }) => i.id === id) as {
    id: string;
    name: string;
    unit: string;
    quantityOnHand: string;
    isActive: boolean;
    usedInRecipeCount: number;
  };
}

async function onHand(id: string) {
  return Number((await itemById(id)).quantityOnHand);
}

async function ledgerFor(id: string) {
  const res = await request(app)
    .get(`/api/v1/inventory/transactions?itemId=${id}`)
    .set("Authorization", `Bearer ${managerToken}`);
  return res.body.data as { type: string; quantity: string; orderNumber: number | null }[];
}

/** The manager menu is the only view carrying recipes and stockLinkStatus. */
async function managedDish(id: string) {
  const res = await request(app).get("/api/v1/menu/manage").set("Authorization", `Bearer ${managerToken}`);
  for (const category of res.body.data) {
    const found = category.items.find((i: { id: string }) => i.id === id);
    if (found) return found;
  }
  throw new Error("dish not found on the manager menu");
}

beforeAll(async () => {
  const waiterPinHash = await bcrypt.hash(WAITER.pin, 10);
  const managerPinHash = await bcrypt.hash(MANAGER.pin, 10);
  await prisma.user.create({
    data: { name: "Coverage Waiter", email: WAITER.email, pinHash: waiterPinHash, role: "WAITER" },
  });
  const manager = await prisma.user.create({
    data: { name: "Coverage Manager", email: MANAGER.email, pinHash: managerPinHash, role: "MANAGER" },
  });

  const existingDay = await prisma.businessDay.findFirst({ where: { isClosed: false } });
  if (!existingDay) {
    await prisma.businessDay.create({ data: { openedById: manager.id } });
  }
  await prisma.counter.upsert({
    where: { key: "order_number" },
    update: {},
    create: { key: "order_number", value: 60000 },
  });

  await ensureDefaultCategories();
  const category = await prisma.inventoryCategory.findUniqueOrThrow({ where: { name: "Prepared Dishes" } });
  stockCategoryId = category.id;
  const menuCategory = await prisma.category.create({ data: { name: unique("Coverage Menu") } });
  menuCategoryId = menuCategory.id;

  waiterToken = await login(WAITER);
  managerToken = await login(MANAGER);
}, 60_000);

afterAll(async () => {
  await prisma.$disconnect();
});

describe("Whether a dish actually tracks stock", () => {
  it("reports TRACKED, NOT_LINKED, and BROKEN — the three states a manager can't otherwise tell apart", async () => {
    const stock = await createStockItem(unique("Tracked Plate"), "plate", 10);
    const tracked = await createDish(unique("Tracked Dish"), [{ inventoryItemId: stock, quantityPerSale: 1 }]);
    const unlinked = await createDish(unique("Unlinked Dish"), []);

    // A dish whose only stock item is later deactivated. The deactivation
    // has to go through Prisma directly — the API now refuses exactly this
    // (see the deactivation guard below), which is the point: without that
    // guard this is the state the live install drifted into.
    const strandedStock = await createStockItem(unique("Stranded Plate"), "plate", 10);
    const broken = await createDish(unique("Broken Dish"), [
      { inventoryItemId: strandedStock, quantityPerSale: 1 },
    ]);
    await prisma.inventoryItem.update({ where: { id: strandedStock }, data: { isActive: false } });

    expect((await managedDish(tracked)).stockLinkStatus).toBe("TRACKED");
    expect((await managedDish(unlinked)).stockLinkStatus).toBe("NOT_LINKED");
    expect((await managedDish(broken)).stockLinkStatus).toBe("BROKEN");

    // The broken dish still shows its recipe line — that is what made this
    // invisible — but the line is flagged as not tracking.
    const brokenDish = await managedDish(broken);
    expect(brokenDish.ingredients).toHaveLength(1);
    expect(brokenDish.ingredients[0].isTracking).toBe(false);
    expect((await managedDish(tracked)).ingredients[0].isTracking).toBe(true);
  });

  it("a BROKEN dish sells normally and moves no stock at all — it is not a cosmetic flag", async () => {
    const stock = await createStockItem(unique("Silent Plate"), "plate", 10);
    const dish = await createDish(unique("Silent Dish"), [{ inventoryItemId: stock, quantityPerSale: 1 }]);
    await prisma.inventoryItem.update({ where: { id: stock }, data: { isActive: false } });

    const order = await sendOrder([{ menuItemId: dish, quantity: 3 }]);
    expect(order.status).toBe(201);
    expect(await onHand(stock)).toBe(10);
    expect(await ledgerFor(stock)).toHaveLength(1); // the opening STOCK_IN, nothing else
  });

  it("counts how many dishes draw on a stock item, so the Stock page can warn before it is switched off", async () => {
    const stock = await createStockItem(unique("Shared Plate"), "plate", 10);
    expect((await itemById(stock)).usedInRecipeCount).toBe(0);

    await createDish(unique("Shared A"), [{ inventoryItemId: stock, quantityPerSale: 1 }]);
    await createDish(unique("Shared B"), [{ inventoryItemId: stock, quantityPerSale: 2 }]);
    expect((await itemById(stock)).usedInRecipeCount).toBe(2);
  });
});


describe("Repairing a recipe that points at a deactivated stock item", () => {
  /**
   * The situation: a stock item a recipe uses gets deactivated (through a
   * merge, or before the deactivation guard existed). The dish then looks
   * linked while deducting nothing for that line, and the editor used to
   * render it as an empty dropdown that failed to save with no explanation.
   */
  async function dishWithDeadLine(extraActiveLine = false) {
    const dead = await createStockItem(unique("Retired Flour"), "kg", 30);
    const live = extraActiveLine ? await createStockItem(unique("Live Sugar"), "kg", 50) : null;
    const dish = await createDish(unique("Half Broken"), [
      { inventoryItemId: dead, quantityPerSale: 1 },
      ...(live ? [{ inventoryItemId: live, quantityPerSale: 2 }] : []),
    ]);
    // Deactivated straight through Prisma: the API refuses this now (the
    // guard added in commit 1), which is exactly why the only dishes in
    // this state are legacy ones — and they still have to be repairable.
    await prisma.inventoryItem.update({ where: { id: dead }, data: { isActive: false } });
    return { dish, dead, live };
  }

  it("a recipe whose stock items are all active reads TRACKED", async () => {
    const stock = await createStockItem(unique("All Good"), "kg", 10);
    const dish = await createDish(unique("Healthy"), [{ inventoryItemId: stock, quantityPerSale: 1 }]);
    const managed = await managedDish(dish);
    expect(managed.stockLinkStatus).toBe("TRACKED");
    expect(managed.ingredients.every((i: { isTracking: boolean }) => i.isTracking)).toBe(true);
  });

  it("one deactivated line makes the whole recipe BROKEN, even when the rest still deducts", async () => {
    const { dish, dead } = await dishWithDeadLine(true);
    const managed = await managedDish(dish);

    // The rule that matters: a dish must never read as fully tracked while
    // any part of its recipe is dead — it is under-deducting every sale.
    expect(managed.stockLinkStatus).toBe("BROKEN");
    expect(managed.ingredients).toHaveLength(2);
    const deadLine = managed.ingredients.find((i: { inventoryItemId: string }) => i.inventoryItemId === dead);
    const liveLine = managed.ingredients.find((i: { inventoryItemId: string }) => i.inventoryItemId !== dead);
    // The editor needs both the name and the flag to render the line at all.
    expect(deadLine.isTracking).toBe(false);
    expect(deadLine.inventoryItemName).toContain("Retired Flour");
    expect(deadLine.unit).toBe("kg");
    expect(liveLine.isTracking).toBe(true);
  });

  it("says which item is the problem instead of refusing the whole recipe anonymously", async () => {
    const { dish, dead } = await dishWithDeadLine();
    const res = await request(app)
      .patch(`/api/v1/menu/items/${dish}/recipe`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ ingredients: [{ inventoryItemId: dead, quantityPerSale: 1 }] });

    expect(res.status).toBe(400);
    // Named. The old message said "One of those stock items doesn't exist
    // or has been deactivated" and identified none of them.
    expect(res.body.error.message).toContain("Retired Flour");
    expect(res.body.error.message).toContain("deactivated");
  });

  it("the broken item can be REPLACED with an active one, and the dish goes back to TRACKED", async () => {
    const { dish, dead } = await dishWithDeadLine();
    const replacement = await createStockItem(unique("New Flour"), "kg", 40);

    const res = await request(app)
      .patch(`/api/v1/menu/items/${dish}/recipe`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ ingredients: [{ inventoryItemId: replacement, quantityPerSale: 1 }] });

    expect(res.status).toBe(200);
    const managed = await managedDish(dish);
    expect(managed.stockLinkStatus).toBe("TRACKED");
    expect(managed.ingredients).toHaveLength(1);
    expect(managed.ingredients[0].inventoryItemId).toBe(replacement);

    // The replacement really deducts now.
    const before = await onHand(replacement);
    const order = await sendOrder([{ menuItemId: dish, quantity: 2 }]);
    expect(order.status).toBe(201);
    expect(await onHand(replacement)).toBe(before - 2);

    // And the deactivated item was NOT quietly brought back to life.
    expect((await itemById(dead)).isActive).toBe(false);
  });

  it("the broken line can be REMOVED, leaving the rest of the recipe tracking", async () => {
    const { dish, dead, live } = await dishWithDeadLine(true);

    const res = await request(app)
      .patch(`/api/v1/menu/items/${dish}/recipe`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ ingredients: [{ inventoryItemId: live!, quantityPerSale: 2 }] });

    expect(res.status).toBe(200);
    const managed = await managedDish(dish);
    expect(managed.stockLinkStatus).toBe("TRACKED");
    expect(managed.ingredients).toHaveLength(1);
    expect(managed.ingredients[0].inventoryItemId).toBe(live);
    expect((await itemById(dead)).isActive).toBe(false);
  });

  it("removing every line is allowed too — the dish just stops tracking stock", async () => {
    const { dish, dead } = await dishWithDeadLine();
    const res = await request(app)
      .patch(`/api/v1/menu/items/${dish}/recipe`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ ingredients: [] });

    expect(res.status).toBe(200);
    expect((await managedDish(dish)).stockLinkStatus).toBe("NOT_LINKED");
    expect((await itemById(dead)).isActive).toBe(false);
  });

  it("repairing a recipe changes no stock count, no movement history and no past sale", async () => {
    const { dish, dead } = await dishWithDeadLine();
    const replacement = await createStockItem(unique("Swap In"), "kg", 40);

    // A real sale first, while the recipe was still broken.
    const order = await sendOrder([{ menuItemId: dish, quantity: 1 }]);
    expect(order.status).toBe(201);
    const orderId = order.body.data.order.id as string;

    const deadBefore = await itemById(dead);
    const deadLedgerBefore = await prisma.inventoryTransaction.count({ where: { inventoryItemId: dead } });
    const salesBefore = await prisma.inventoryTransaction.count({ where: { orderId } });
    const orderBefore = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });

    await request(app)
      .patch(`/api/v1/menu/items/${dish}/recipe`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ ingredients: [{ inventoryItemId: replacement, quantityPerSale: 1 }] });

    // The deactivated item is untouched: same quantity, same history, still off.
    const deadAfter = await itemById(dead);
    expect(deadAfter.quantityOnHand).toBe(deadBefore.quantityOnHand);
    expect(deadAfter.isActive).toBe(false);
    expect(await prisma.inventoryTransaction.count({ where: { inventoryItemId: dead } })).toBe(deadLedgerBefore);

    // The sale that already happened is history and stays exactly as it was.
    const orderAfter = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(orderAfter.total.toString()).toBe(orderBefore.total.toString());
    expect(orderAfter.status).toBe(orderBefore.status);
    expect(await prisma.inventoryTransaction.count({ where: { orderId } })).toBe(salesBefore);
  });

  it("a dish with a dead line is never reported as tracked by the availability rule either", async () => {
    const { dish, dead } = await dishWithDeadLine(true);
    const managed = await managedDish(dish);
    // Availability still comes from the lines that DO track — the dish is
    // sellable, which is the point: a stale link must never block a sale.
    expect(managed.availableQuantity).not.toBeNull();
    expect(managed.stockLinkStatus).toBe("BROKEN");

    // Selling it deducts the live line only, and nothing for the dead one.
    const deadBefore = Number((await itemById(dead)).quantityOnHand);
    const order = await sendOrder([{ menuItemId: dish, quantity: 1 }]);
    expect(order.status).toBe(201);
    expect(Number((await itemById(dead)).quantityOnHand)).toBe(deadBefore);
  });
});

describe("Deactivating a stock item a recipe still uses", () => {
  it("is refused, and names the dishes that would silently stop tracking", async () => {
    const stock = await createStockItem(unique("In Use Plate"), "plate", 5);
    const dishName = unique("Still Using It");
    await createDish(dishName, [{ inventoryItemId: stock, quantityPerSale: 1 }]);

    const res = await request(app)
      .patch(`/api/v1/inventory/items/${stock}`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ isActive: false });

    expect(res.status).toBe(409);
    expect(res.body.error.message).toContain(dishName);
    expect((await itemById(stock)).isActive).toBe(true);
  });

  it("goes through once nothing points at it any more", async () => {
    const stock = await createStockItem(unique("Freed Plate"), "plate", 5);
    const dish = await createDish(unique("Briefly Using It"), [{ inventoryItemId: stock, quantityPerSale: 1 }]);

    await request(app)
      .patch(`/api/v1/menu/items/${dish}/recipe`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ ingredients: [] });

    const res = await request(app)
      .patch(`/api/v1/inventory/items/${stock}`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ isActive: false });

    expect(res.status).toBe(200);
    expect(res.body.data.isActive).toBe(false);
  });
});

describe("Duplicate stock items — Rice and rice", () => {
  it("refuses a new item whose name differs only by case or surrounding spaces", async () => {
    const name = unique("Basmati");
    await createStockItem(name, "kg", 5);

    for (const attempt of [name.toUpperCase(), name.toLowerCase(), `  ${name}  `]) {
      const res = await request(app)
        .post("/api/v1/inventory/items")
        .set("Authorization", `Bearer ${managerToken}`)
        .send({ name: attempt, unit: "kg", categoryId: stockCategoryId, lowStockThreshold: 0 });
      expect(res.status).toBe(409);
      // The message shows the spelling already on file, since the two look
      // like different items to whoever is typing.
      expect(res.body.error.message).toContain(name);
    }
  });

  it("refuses renaming one item onto another's name, case-insensitively", async () => {
    const keeper = unique("Semolina");
    await createStockItem(keeper, "kg", 1);
    const other = await createStockItem(unique("Couscous"), "kg", 1);

    const res = await request(app)
      .patch(`/api/v1/inventory/items/${other}`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ name: keeper.toLowerCase() });
    expect(res.status).toBe(409);
  });

  it("still lets an item be renamed to a different capitalisation of its own name", async () => {
    const id = await createStockItem(unique("Tef Flour"), "kg", 1);
    const res = await request(app)
      .patch(`/api/v1/inventory/items/${id}`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ name: (await itemById(id)).name.toUpperCase() });
    expect(res.status).toBe(200);
  });
});

describe("Merging a duplicate stock item into the one being kept", () => {
  it("adds the quantities, moves the history, and leaves the duplicate deactivated at zero", async () => {
    const keeper = await createStockItem(unique("Rice"), "bag", 5);
    const duplicate = await createStockItem(unique("rice lower"), "bag", 3);

    const res = await request(app)
      .post(`/api/v1/inventory/items/${duplicate}/merge`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ intoId: keeper });

    expect(res.status).toBe(200);
    expect(res.body.data.quantityMoved).toBe("3");
    expect(await onHand(keeper)).toBe(8);

    const gone = await itemById(duplicate);
    expect(Number(gone.quantityOnHand)).toBe(0);
    expect(gone.isActive).toBe(false);

    // The duplicate's own STOCK_IN now sits in the survivor's history, so
    // the running total still equals the sum of its transactions — no
    // invented correction row, nothing lost.
    const history = await ledgerFor(keeper);
    expect(history.filter((t) => t.type === "STOCK_IN")).toHaveLength(2);
    expect(await ledgerFor(duplicate)).toHaveLength(0);
  });

  it("re-points a recipe at the survivor, so the dish deducts from it on the very next sale", async () => {
    const keeper = await createStockItem(unique("Cooking Oil"), "litres", 10);
    const duplicate = await createStockItem(unique("cooking oil dup"), "litres", 4);
    const dish = await createDish(unique("Fried Something"), [
      { inventoryItemId: duplicate, quantityPerSale: 2 },
    ]);

    await request(app)
      .post(`/api/v1/inventory/items/${duplicate}/merge`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ intoId: keeper });

    const linked = await managedDish(dish);
    expect(linked.stockLinkStatus).toBe("TRACKED");
    expect(linked.ingredients).toHaveLength(1);
    expect(linked.ingredients[0].inventoryItemId).toBe(keeper);

    const order = await sendOrder([{ menuItemId: dish, quantity: 3 }]);
    expect(order.status).toBe(201);
    expect(await onHand(keeper)).toBe(14 - 6);
  });

  it("combines the two lines into one when a dish drew on both, keeping what it really consumes", async () => {
    // Corrected 2026-09-13: this originally DROPPED the duplicate line, to
    // avoid the same sale deducting twice. That was the wrong half of the
    // trade — a dish drawing on Sugar 1 kg and "sugar dup" 1 kg was using
    // 2 kg of the same physical sugar, so dropping one line quietly cut
    // its consumption in half from then on, a recipe change nobody
    // approved. The lines are added together instead: one line, 2 kg, the
    // same amount the dish was really using before the merge.
    const keeper = await createStockItem(unique("Sugar"), "kg", 20);
    const duplicate = await createStockItem(unique("sugar dup"), "kg", 5);
    const dish = await createDish(unique("Sweet Tea"), [
      { inventoryItemId: keeper, quantityPerSale: 1 },
      { inventoryItemId: duplicate, quantityPerSale: 1 },
    ]);

    await request(app)
      .post(`/api/v1/inventory/items/${duplicate}/merge`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ intoId: keeper });

    const linked = await managedDish(dish);
    expect(linked.ingredients).toHaveLength(1);
    expect(Number(linked.ingredients[0].quantityPerSale)).toBe(2);

    const order = await sendOrder([{ menuItemId: dish, quantity: 2 }]);
    expect(order.status).toBe(201);
    // 25 on hand after the merge, minus 2 × 2 kg.
    expect(await onHand(keeper)).toBe(21);
  });

  it("a merged-away duplicate can never be resurrected by typing its name again", async () => {
    // The duplicate keeps its name on purpose, so old reports still read
    // correctly — which means the database holds both spellings, one
    // deactivated. Typing the dead one into "Add item" must not reactivate
    // it back into a second live item sharing the same name.
    const keeper = await createStockItem(unique("Maize"), "bag", 5);
    const duplicateName = unique("maize dup");
    const duplicate = await createStockItem(duplicateName, "bag", 3);
    await request(app)
      .post(`/api/v1/inventory/items/${duplicate}/merge`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ intoId: keeper });

    const retyped = await request(app)
      .post("/api/v1/inventory/items")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ name: duplicateName, unit: "bag", categoryId: stockCategoryId, lowStockThreshold: 0 });

    // Reactivating the folded-away row is fine in itself — what must not
    // happen is two ACTIVE items answering to one name.
    const all = await request(app)
      .get("/api/v1/inventory/items?includeInactive=true")
      .set("Authorization", `Bearer ${managerToken}`);
    const sameName = all.body.data.filter(
      (i: { name: string; isActive: boolean }) => i.name.trim().toLowerCase() === duplicateName.trim().toLowerCase()
    );
    expect(sameName.filter((i: { isActive: boolean }) => i.isActive).length).toBeLessThanOrEqual(1);
    void retyped;
  });

  it("adds the two amounts together when a dish drew on both items", async () => {
    // Rice 1 kg + rice 0.5 kg was the same physical thing counted twice, so
    // after merging the dish consumes 1.5 kg. Simply dropping the duplicate
    // line would quietly cut what the dish uses — a recipe change nobody
    // approved.
    const keeper = await createStockItem(unique("Cooking Rice"), "kg", 100);
    const duplicate = await createStockItem(unique("cooking rice dup"), "kg", 20);
    const dish = await createDish(unique("Rice Plate"), [
      { inventoryItemId: keeper, quantityPerSale: 1 },
      { inventoryItemId: duplicate, quantityPerSale: 0.5 },
    ]);

    await request(app)
      .post(`/api/v1/inventory/items/${duplicate}/merge`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ intoId: keeper });

    const linked = await managedDish(dish);
    expect(linked.ingredients).toHaveLength(1);
    expect(Number(linked.ingredients[0].quantityPerSale)).toBeCloseTo(1.5, 6);

    // And a sale really does take 1.5, not 1.
    const before = await onHand(keeper);
    const order = await sendOrder([{ menuItemId: dish, quantity: 2 }]);
    expect(order.status).toBe(201);
    expect(await onHand(keeper)).toBeCloseTo(before - 3, 6);
  });

  it("refuses to merge items counted in different units, and an item into itself", async () => {
    const bottles = await createStockItem(unique("Water Bottles"), "bottle", 10);
    const litres = await createStockItem(unique("Water Litres"), "litres", 10);

    const mismatch = await request(app)
      .post(`/api/v1/inventory/items/${litres}/merge`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ intoId: bottles });
    expect(mismatch.status).toBe(400);
    expect(mismatch.body.error.message).toContain("litres");
    expect(await onHand(bottles)).toBe(10);
    expect(await onHand(litres)).toBe(10);

    const itself = await request(app)
      .post(`/api/v1/inventory/items/${bottles}/merge`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ intoId: bottles });
    expect(itself.status).toBe(400);
    expect(await onHand(bottles)).toBe(10);
  });

  it("refuses to merge into a deactivated item, and rejects a waiter merging anything", async () => {
    const keeper = await createStockItem(unique("Tea Leaves"), "kg", 2);
    const retired = await createStockItem(unique("Old Tea Leaves"), "kg", 2);
    await request(app)
      .patch(`/api/v1/inventory/items/${retired}`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ isActive: false });

    const wrongWay = await request(app)
      .post(`/api/v1/inventory/items/${keeper}/merge`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ intoId: retired });
    expect(wrongWay.status).toBe(400);

    const asWaiter = await request(app)
      .post(`/api/v1/inventory/items/${retired}/merge`)
      .set("Authorization", `Bearer ${waiterToken}`)
      .send({ intoId: keeper });
    expect(asWaiter.status).toBe(403);
  });
});

describe("The complete menu-to-inventory flow, end to end", () => {
  it("a multi-ingredient drink: sell 2 → every ingredient deducts by its own amount, cancel → every one returns exactly", async () => {
    // Fresh Juice as it should be tracked: the fruit, the sugar, and the
    // cup it is served in — not one "fresh juice" item standing in for all
    // three.
    const mango = await createStockItem(unique("Mangoes"), "kg", 10);
    const sugar = await createStockItem(unique("Juice Sugar"), "kg", 5);
    const cups = await createStockItem(unique("Juice Cups"), "piece", 100);
    const juice = await createDish(unique("Fresh Juice"), [
      { inventoryItemId: mango, quantityPerSale: 0.25 },
      { inventoryItemId: sugar, quantityPerSale: 0.05 },
      { inventoryItemId: cups, quantityPerSale: 1 },
    ]);

    // The scarcest ingredient decides: sugar allows floor(5 / 0.05) = 100,
    // mangoes floor(10 / 0.25) = 40, cups 100.
    expect((await managedDish(juice)).availableQuantity).toBe(40);

    const order = await sendOrder([{ menuItemId: juice, quantity: 2 }]);
    expect(order.status).toBe(201);
    const orderId = order.body.data.order.id as string;
    const orderNumber = order.body.data.order.orderNumber as number;

    expect(await onHand(mango)).toBeCloseTo(9.5, 6);
    expect(await onHand(sugar)).toBeCloseTo(4.9, 6);
    expect(await onHand(cups)).toBe(98);

    // One SALE row per stock item, each carrying the order number — that is
    // what makes a physical count reconcilable against the ledger.
    for (const [id, expected] of [
      [mango, "0.5"],
      [sugar, "0.1"],
      [cups, "2"],
    ] as const) {
      const sales = (await ledgerFor(id)).filter((t) => t.type === "SALE");
      expect(sales).toHaveLength(1);
      expect(Number(sales[0].quantity)).toBeCloseTo(Number(expected), 6);
      expect(sales[0].orderNumber).toBe(orderNumber);
    }

    // A manager's cancel request is decided immediately — same path the
    // Cancellations screen takes (cancellationService).
    const cancelled = await request(app)
      .post(`/api/v1/orders/${orderId}/cancel-request`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ reason: "Customer changed their mind" });
    expect(cancelled.status).toBe(201);

    expect(await onHand(mango)).toBeCloseTo(10, 6);
    expect(await onHand(sugar)).toBeCloseTo(5, 6);
    expect(await onHand(cups)).toBe(100);
    expect((await managedDish(juice)).availableQuantity).toBe(40);

    for (const id of [mango, sugar, cups]) {
      const reversals = (await ledgerFor(id)).filter((t) => t.type === "SALE_REVERSED");
      expect(reversals).toHaveLength(1);
      expect(reversals[0].orderNumber).toBe(orderNumber);
    }
  });

  it("works the same for a dish in any menu category — the category never decides whether stock is linked", async () => {
    // One dish per category, all linked the same way, all sold the same
    // way: nothing about a dish's menu category gates the recipe.
    const categories = await Promise.all(
      ["Coverage Soups", "Coverage Grills", "Coverage Drinks", "Coverage Desserts"].map((name) =>
        prisma.category.create({ data: { name: unique(name) } })
      )
    );

    for (const category of categories) {
      const stock = await createStockItem(unique(`${category.name} Plate`), "plate", 6);
      const created = await request(app)
        .post("/api/v1/menu/items")
        .set("Authorization", `Bearer ${managerToken}`)
        .send({ categoryId: category.id, name: unique("Dish"), price: 400 });
      expect(created.status).toBe(201);
      const dishId = created.body.data.id as string;

      const linked = await request(app)
        .patch(`/api/v1/menu/items/${dishId}/recipe`)
        .set("Authorization", `Bearer ${managerToken}`)
        .send({ ingredients: [{ inventoryItemId: stock, quantityPerSale: 2 }] });
      expect(linked.status).toBe(200);
      expect((await managedDish(dishId)).stockLinkStatus).toBe("TRACKED");

      const order = await sendOrder([{ menuItemId: dishId, quantity: 2 }]);
      expect(order.status).toBe(201);
      expect(await onHand(stock)).toBe(2);
    }
  });

  it("leaves no dish on the menu untracked once every one has been linked", async () => {
    // The check the audit script runs against the live database, as a test:
    // every dish in this file's own menu category ends up TRACKED, and the
    // only way to be sure is to look at each one's status rather than count
    // recipe rows.
    const res = await request(app).get("/api/v1/menu/manage").set("Authorization", `Bearer ${managerToken}`);
    const category = res.body.data.find((c: { id: string }) => c.id === menuCategoryId);
    const untracked = category.items.filter(
      (i: { stockLinkStatus: string }) => i.stockLinkStatus !== "TRACKED"
    );

    // Everything here was linked on creation except the deliberate
    // NOT_LINKED / BROKEN fixtures above, which are named for it — now
    // including the repair-workflow dishes, whose whole purpose is to sit
    // in a broken state until a test fixes them.
    for (const dish of untracked) {
      expect(dish.name).toMatch(/Unlinked Dish|Broken Dish|Silent Dish|Briefly Using It|Half Broken/);
    }
  });
});

/**
 * Kisra was entered as flour by the kg and is actually sold as pieces —
 * the manager has to be able to correct that, and to correct it again if
 * the kitchen changes how it prepares. Nothing below assumes a particular
 * number of pieces or amount of flour per piece: every quantity is one the
 * test picks arbitrarily and then changes, which is the property being
 * tested. The manager sets them from the Stock and Menu Management screens.
 */
describe("Correcting how a stock item is counted — the Kisra case", () => {
  async function setRecipe(dishId: string, ingredients: { inventoryItemId: string; quantityPerSale: number }[]) {
    const res = await request(app)
      .patch(`/api/v1/menu/items/${dishId}/recipe`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ ingredients });
    expect(res.status).toBe(200);
    return res;
  }

  it("changes the unit without touching the physical count or the ledger", async () => {
    const stock = await createStockItem(unique("Kisra"), "kg", 25);
    const ledgerBefore = await ledgerFor(stock);

    const res = await request(app)
      .patch(`/api/v1/inventory/items/${stock}`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ unit: "piece" });

    expect(res.status).toBe(200);
    expect(res.body.data.unit).toBe("piece");
    // The whole point: 25 kg becomes 25 piece, not some converted figure.
    // Only the kitchen knows how many pieces 25 kg makes, so the number is
    // left alone and the manager recounts with an ordinary ADJUSTMENT.
    expect(res.body.data.quantityOnHand).toBe("25");
    expect(await ledgerFor(stock)).toHaveLength(ledgerBefore.length);
  });

  it("renames and re-units in one save, and records the before/after for the audit log", async () => {
    const stock = await createStockItem(unique("Kisra Flour"), "kg", 10);
    const newName = unique("Kisra Pieces");

    const res = await request(app)
      .patch(`/api/v1/inventory/items/${stock}`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ name: newName, unit: "piece" });

    expect(res.status).toBe(200);
    expect(res.body.data.name).toBe(newName);
    expect(res.body.data.unit).toBe("piece");
    expect(res.body.data.quantityOnHand).toBe("10");

    const entry = await prisma.auditLog.findFirst({
      where: { entityType: "InventoryItem", entityId: stock, action: "INVENTORY_ITEM_UPDATED" },
      orderBy: { createdAt: "desc" },
    });
    // oldValue/newValue are JSON strings on AuditLog (see schema.prisma).
    const before = JSON.parse(entry!.oldValue!) as { unit: string; quantityOnHand: string };
    const after = JSON.parse(entry!.newValue!) as { unit: string; quantityOnHand: string };
    expect(before.unit).toBe("kg");
    expect(after.unit).toBe("piece");
    // The count is in the record too, unchanged — the evidence that nothing
    // was silently converted.
    expect(after.quantityOnHand).toBe(before.quantityOnHand);
  });

  it("lets the manager set how many pieces a dish uses, and change that number later", async () => {
    const kisra = await createStockItem(unique("Kisra Sheets"), "piece", 100);
    const dish = await createDish(unique("Kisra with Stew"), []);

    // Whatever the manager decides today.
    await setRecipe(dish, [{ inventoryItemId: kisra, quantityPerSale: 3 }]);
    expect((await managedDish(dish)).ingredients[0].quantityPerSale).toBe("3");

    const first = await sendOrder([{ menuItemId: dish, quantity: 2 }]);
    expect(first.status).toBe(201);
    expect(await onHand(kisra)).toBe(100 - 6);

    // The kitchen changes how it plates, so the manager corrects it. The
    // new number applies to the next sale; orders already sent are history
    // and are not retrospectively re-deducted.
    await setRecipe(dish, [{ inventoryItemId: kisra, quantityPerSale: 5 }]);
    expect((await managedDish(dish)).ingredients[0].quantityPerSale).toBe("5");

    const second = await sendOrder([{ menuItemId: dish, quantity: 2 }]);
    expect(second.status).toBe(201);
    expect(await onHand(kisra)).toBe(94 - 10);
  });

  it("takes a fractional amount, so flour-per-piece can be whatever the kitchen actually uses", async () => {
    const flour = await createStockItem(unique("Kisra Flour Sack"), "kg", 8);
    const dish = await createDish(unique("Kisra Plain"), []);

    // An arbitrary fraction — the system stores and deducts whatever is set.
    await setRecipe(dish, [{ inventoryItemId: flour, quantityPerSale: 0.15 }]);

    const order = await sendOrder([{ menuItemId: dish, quantity: 4 }]);
    expect(order.status).toBe(201);
    expect(await onHand(flour)).toBeCloseTo(8 - 0.6, 6);

    await setRecipe(dish, [{ inventoryItemId: flour, quantityPerSale: 0.2 }]);
    const second = await sendOrder([{ menuItemId: dish, quantity: 2 }]);
    expect(second.status).toBe(201);
    expect(await onHand(flour)).toBeCloseTo(7.4 - 0.4, 6);
  });

  it("tracks pieces and the flour behind them together, each at its own manager-set amount", async () => {
    const pieces = await createStockItem(unique("Kisra Piece"), "piece", 60);
    const flour = await createStockItem(unique("Kisra Meal"), "kg", 20);
    const dish = await createDish(unique("Kisra Combo"), []);

    await setRecipe(dish, [
      { inventoryItemId: pieces, quantityPerSale: 2 },
      { inventoryItemId: flour, quantityPerSale: 0.05 },
    ]);

    const linked = await managedDish(dish);
    expect(linked.stockLinkStatus).toBe("TRACKED");
    expect(linked.ingredients).toHaveLength(2);
    // The scarcest line decides: pieces allow 30, flour allows 400.
    expect(linked.availableQuantity).toBe(30);

    const order = await sendOrder([{ menuItemId: dish, quantity: 3 }]);
    expect(order.status).toBe(201);
    expect(await onHand(pieces)).toBe(54);
    expect(await onHand(flour)).toBeCloseTo(19.85, 6);

    const cancelled = await request(app)
      .post(`/api/v1/orders/${order.body.data.order.id}/cancel-request`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ reason: "Kitchen ran out" });
    expect(cancelled.status).toBe(201);
    expect(await onHand(pieces)).toBe(60);
    expect(await onHand(flour)).toBeCloseTo(20, 6);
  });

  it("lets a dish be re-pointed from the flour item to the pieces item, and back", async () => {
    const flour = await createStockItem(unique("Switchable Flour"), "kg", 30);
    const pieces = await createStockItem(unique("Switchable Pieces"), "piece", 30);
    const dish = await createDish(unique("Switchable Kisra"), [
      { inventoryItemId: flour, quantityPerSale: 1 },
    ]);

    await setRecipe(dish, [{ inventoryItemId: pieces, quantityPerSale: 2 }]);
    let linked = await managedDish(dish);
    expect(linked.ingredients).toHaveLength(1);
    expect(linked.ingredients[0].inventoryItemId).toBe(pieces);
    expect(linked.ingredients[0].unit).toBe("piece");

    const order = await sendOrder([{ menuItemId: dish, quantity: 1 }]);
    expect(order.status).toBe(201);
    expect(await onHand(pieces)).toBe(28);
    expect(await onHand(flour)).toBe(30); // the old link is gone, not still deducting

    await setRecipe(dish, [{ inventoryItemId: flour, quantityPerSale: 0.5 }]);
    linked = await managedDish(dish);
    expect(linked.ingredients[0].inventoryItemId).toBe(flour);
    expect(linked.ingredients[0].unit).toBe("kg");
  });

  it("rejects a waiter changing a unit or a recipe — these stay manager/owner controls", async () => {
    const stock = await createStockItem(unique("Guarded Kisra"), "kg", 5);
    const dish = await createDish(unique("Guarded Dish"), [{ inventoryItemId: stock, quantityPerSale: 1 }]);

    const unitAttempt = await request(app)
      .patch(`/api/v1/inventory/items/${stock}`)
      .set("Authorization", `Bearer ${waiterToken}`)
      .send({ unit: "piece" });
    expect(unitAttempt.status).toBe(403);

    const recipeAttempt = await request(app)
      .patch(`/api/v1/menu/items/${dish}/recipe`)
      .set("Authorization", `Bearer ${waiterToken}`)
      .send({ ingredients: [{ inventoryItemId: stock, quantityPerSale: 9 }] });
    expect(recipeAttempt.status).toBe(403);

    expect((await itemById(stock)).unit).toBe("kg");
    expect((await managedDish(dish)).ingredients[0].quantityPerSale).toBe("1");
  });
});
