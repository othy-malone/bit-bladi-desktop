import net from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import bcrypt from "bcryptjs";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";

/**
 * Online ordering (2026-09-18), plus the case it deliberately is NOT.
 *
 * Two properties are under test here:
 *
 *  1. An online order is its own session and its own bill, so two
 *     simultaneous online orders never merge — the one genuine rule change
 *     this feature makes.
 *  2. A takeaway is NOT an order type. "Take Away Chicken" is an ordinary
 *     menu item and must behave exactly like any other dish, all the way
 *     through KOT, bill, payment, receipt, stock and reports.
 */

let testPrinterServer: net.Server;

const app = createApp();

// PINs must be unique across the WHOLE suite, not just this file: sign-in
// matches on the PIN alone (pinAuth.findUserByPin scans every active user
// and ignores the email), and test.db is shared between files in a run. Two
// files sharing a PIN means one of them silently logs in as the other's
// user and fails on a role check. 31xx was unused — keep it that way.
const WAITER = { email: "online-waiter@bitbladi.dev", pin: "3101" };
const CASHIER = { email: "online-cashier@bitbladi.dev", pin: "3102" };
const MANAGER = { email: "online-manager@bitbladi.dev", pin: "3103" };
const OWNER = { email: "online-owner@bitbladi.dev", pin: "3104" };

let waiterToken: string;
let cashierToken: string;
let managerToken: string;
let ownerToken: string;
let chickenId: string;
let takeAwayChickenId: string;
let dineInTableId: string;
let shiftId: string;
let stockItemId: string;
let takeAwayStockItemId: string;

async function sendOnlineOrder(quantity = 1, onlineDetails?: Record<string, string>) {
  return request(app)
    .post("/api/v1/orders")
    .set("Authorization", `Bearer ${waiterToken}`)
    .send({ orderType: "ONLINE", onlineDetails, items: [{ menuItemId: chickenId, quantity }] });
}

async function addRound(tableSessionId: string, quantity = 1) {
  return request(app)
    .post("/api/v1/orders")
    .set("Authorization", `Bearer ${waiterToken}`)
    .send({ tableSessionId, items: [{ menuItemId: chickenId, quantity }] });
}

async function sendTableOrder(tableId: string, menuItemId: string, quantity = 1) {
  return request(app)
    .post("/api/v1/orders")
    .set("Authorization", `Bearer ${waiterToken}`)
    .send({ tableId, items: [{ menuItemId, quantity }] });
}

async function printOnlineBill(sessionId: string) {
  return request(app)
    .post(`/api/v1/online-orders/${sessionId}/bill/print`)
    .set("Authorization", `Bearer ${waiterToken}`)
    .send({});
}

async function printTableBill(tableId: string) {
  return request(app)
    .post(`/api/v1/tables/${tableId}/bill/print`)
    .set("Authorization", `Bearer ${waiterToken}`)
    .send({});
}

async function openBill(target: { tableId: string } | { tableSessionId: string }) {
  return request(app).post("/api/v1/bills").set("Authorization", `Bearer ${cashierToken}`).send(target);
}

/**
 * `channel` is the specific button the cashier tapped within a method — the
 * three M-Pesa rails are told apart by it, and it is what a receipt and the
 * order list show when there is one. Left out here for the plain
 * Cash/Card/Paid Online case, which have no channels.
 */
async function pay(billId: string, amount: number, methodCode: string, channel?: string) {
  return request(app)
    .post("/api/v1/payments")
    .set("Authorization", `Bearer ${cashierToken}`)
    .send({
      billId,
      amount,
      methodCode,
      channel,
      reference: methodCode === "MPESA" ? "TEST-MPESA-REF" : undefined,
    });
}

function railExpected(balance: { reconciliation: { key: string; expected: string }[] }, key: string) {
  return balance.reconciliation.find((r) => r.key === key)!.expected;
}

/** The live balance preview for the shift opened in the reconciliation tests. */
async function shiftBalance() {
  return request(app)
    .get(`/api/v1/shifts/${shiftId}/balance`)
    .set("Authorization", `Bearer ${cashierToken}`);
}

beforeAll(async () => {
  // A real local listener standing in for the thermal printer, same as
  // billing.test.ts — "the KOT printed" has to mean something received it.
  await prisma.printer.deleteMany({});
  testPrinterServer = net.createServer((socket) => socket.on("data", () => {}));
  await new Promise<void>((resolve) => testPrinterServer.listen(0, "127.0.0.1", () => resolve()));
  const port = (testPrinterServer.address() as net.AddressInfo).port;
  await prisma.printer.create({
    data: {
      name: "Online Orders Test Printer",
      type: "ALL",
      connectionType: "NETWORK",
      ip: "127.0.0.1",
      port,
      isEnabled: true,
    },
  });

  await prisma.user.create({
    data: {
      name: "Online Waiter",
      email: WAITER.email,
      pinHash: await bcrypt.hash(WAITER.pin, 10),
      role: "WAITER",
    },
  });
  await prisma.user.create({
    data: {
      name: "Online Cashier",
      email: CASHIER.email,
      pinHash: await bcrypt.hash(CASHIER.pin, 10),
      role: "CASHIER",
    },
  });
  await prisma.user.create({
    data: {
      name: "Online Manager",
      email: MANAGER.email,
      pinHash: await bcrypt.hash(MANAGER.pin, 10),
      role: "MANAGER",
    },
  });
  const owner = await prisma.user.create({
    data: {
      name: "Online Owner",
      email: OWNER.email,
      pinHash: await bcrypt.hash(OWNER.pin, 10),
      role: "OWNER",
    },
  });

  const openDay = await prisma.businessDay.findFirst({ where: { isClosed: false } });
  if (!openDay) await prisma.businessDay.create({ data: { openedById: owner.id } });

  const table = await prisma.restaurantTable.create({ data: { number: "OL-01", capacity: 4 } });
  dineInTableId = table.id;

  const category = await prisma.category.create({ data: { name: "Online Test Category" } });
  const chicken = await prisma.menuItem.create({
    data: { categoryId: category.id, name: "Online Test Chicken", price: 500 },
  });
  chickenId = chicken.id;

  // The takeaway case: an ORDINARY menu item that happens to be named
  // "Take Away ...", created through the same Category/MenuItem path Menu
  // Management uses. Nothing about it is special to the code.
  const takeAwayChicken = await prisma.menuItem.create({
    data: { categoryId: category.id, name: "Take Away Chicken", price: 550 },
  });
  takeAwayChickenId = takeAwayChicken.id;

  // Linked stock, so both dishes can be checked against the same recipe
  // machinery every other dish uses.
  const stockItem = await prisma.inventoryItem.create({
    data: { name: "Online Test Chicken Stock", unit: "piece", quantityOnHand: 500 },
  });
  stockItemId = stockItem.id;
  await prisma.menuItemIngredient.create({
    data: { menuItemId: chicken.id, inventoryItemId: stockItem.id, quantityPerSale: 1 },
  });

  const takeAwayStock = await prisma.inventoryItem.create({
    data: { name: "Take Away Packaging Stock", unit: "piece", quantityOnHand: 500 },
  });
  takeAwayStockItemId = takeAwayStock.id;
  await prisma.menuItemIngredient.create({
    data: { menuItemId: takeAwayChicken.id, inventoryItemId: takeAwayStock.id, quantityPerSale: 1 },
  });

  for (const [code, label] of [
    ["CASH", "Cash"],
    ["MPESA", "M-Pesa"],
    ["CARD", "Card"],
    ["ONLINE", "Paid Online"],
  ] as const) {
    await prisma.paymentMethod.upsert({ where: { code }, update: {}, create: { code, label } });
  }

  // test.db is built with `prisma db push`, which applies the schema but no
  // seed data — so every counter this file's flows draw from has to exist
  // before they run (shift_number included: opening a shift increments it,
  // and a missing row surfaces as a 500, not a friendly error).
  for (const key of ["order_number", "bill_number", "receipt_number", "shift_number"]) {
    await prisma.counter.upsert({ where: { key }, update: {}, create: { key, value: 40000 } });
  }

  waiterToken = (await request(app).post("/api/v1/auth/login").send(WAITER)).body.data.accessToken;
  cashierToken = (await request(app).post("/api/v1/auth/login").send(CASHIER)).body.data.accessToken;
  managerToken = (await request(app).post("/api/v1/auth/login").send(MANAGER)).body.data.accessToken;
  ownerToken = (await request(app).post("/api/v1/auth/login").send(OWNER)).body.data.accessToken;
});

afterAll(async () => {
  await prisma.printer.deleteMany({});
  if (testPrinterServer) await new Promise<void>((resolve) => testPrinterServer.close(() => resolve()));
  await prisma.$disconnect();
});

describe("A Take Away menu item is just a menu item", () => {
  it("is offered on the menu like any other dish, at its own price", async () => {
    const res = await request(app).get("/api/v1/menu");
    expect(res.status).toBe(200);
    const category = res.body.data.find((c: { name: string }) => c.name === "Online Test Category");
    const item = category.items.find((i: { name: string }) => i.name === "Take Away Chicken");
    expect(item).toBeTruthy();
    expect(Number(item.price)).toBe(550);
  });

  it("goes menu item -> order -> KOT -> bill -> payment -> receipt -> stock on a normal table", async () => {
    const table = await prisma.restaurantTable.create({ data: { number: "OL-TA", capacity: 2 } });
    const stockBefore = await prisma.inventoryItem.findUniqueOrThrow({ where: { id: takeAwayStockItemId } });

    // Ordered exactly like any dish: a plain tableId order, no order type.
    const created = await sendTableOrder(table.id, takeAwayChickenId, 2);
    expect(created.status).toBe(201);
    expect(created.body.data.kind).toBe("DINE_IN");
    expect(created.body.data.order.items[0].name).toBe("Take Away Chicken");
    expect(Number(created.body.data.order.total)).toBe(1100);

    // KOT: same automatic print as any other order.
    expect(created.body.data.order.kitchenOrderId).toBeTruthy();
    expect(created.body.data.order.kotPrintedAt).not.toBeNull();
    const kot = await request(app)
      .get(`/api/v1/documents/kots/${created.body.data.order.kitchenOrderId}`)
      .set("Authorization", `Bearer ${waiterToken}`);
    expect(kot.status).toBe(200);
    expect(JSON.stringify(kot.body.data)).toContain("TAKE AWAY CHICKEN");

    // Bill, payment and receipt: the ordinary table path, untouched.
    const printed = await printTableBill(table.id);
    expect(printed.status).toBe(200);
    const bill = await openBill({ tableId: table.id });
    expect(bill.status).toBe(201);
    expect(bill.body.data.bill.kind).toBe("DINE_IN");
    expect(Number(bill.body.data.bill.total)).toBe(1100);

    const paid = await pay(bill.body.data.bill.id, 1100, "CASH");
    expect(paid.status).toBe(201);
    expect(paid.body.data.receipt.id).toBeTruthy();

    // Stock: deducted by the ordinary recipe, 1 per sale x 2 sold.
    const stockAfter = await prisma.inventoryItem.findUniqueOrThrow({ where: { id: takeAwayStockItemId } });
    expect(Number(stockBefore.quantityOnHand) - Number(stockAfter.quantityOnHand)).toBe(2);

    // The table is released exactly as it always was.
    const after = await prisma.restaurantTable.findUniqueOrThrow({ where: { id: table.id } });
    expect(after.status).toBe("AVAILABLE");
  });

  it("appears in the product report by name, and creates no order type of its own", async () => {
    const products = await request(app)
      .get("/api/v1/reports/products")
      .set("Authorization", `Bearer ${ownerToken}`);
    expect(products.status).toBe(200);
    expect(products.body.data.some((r: { name: string }) => r.name === "Take Away Chicken")).toBe(true);

    const orderTypes = await request(app)
      .get("/api/v1/reports/order-types")
      .set("Authorization", `Bearer ${ownerToken}`);
    expect(orderTypes.status).toBe(200);
    // Exactly two order types exist. "Take Away" is not one of them.
    expect(orderTypes.body.data.map((r: { kind: string }) => r.kind)).toEqual(["DINE_IN", "ONLINE"]);
    expect(orderTypes.body.data.some((r: { label: string }) => /take\s*away/i.test(r.label))).toBe(false);
  });

  it("has no pseudo-table and no order-type kind of its own", async () => {
    // `kind` is a plain TEXT column, so this query is legal — it simply
    // finds nothing, which is the point: selling takeaway food creates no
    // table, no kind and no session rule anywhere.
    const takeawayTables = await prisma.restaurantTable.findMany({
      where: { OR: [{ number: { contains: "TAKE" } }, { kind: "TAKEAWAY" }] },
    });
    expect(takeawayTables).toHaveLength(0);

    // Whatever kinds exist at this point, they can only ever be the two real
    // ones. (ONLINE may not have been created yet — the pseudo-table is made
    // on demand — so this asserts the set is a subset, not an exact match.)
    const kinds = await prisma.restaurantTable.findMany({ select: { kind: true }, distinct: ["kind"] });
    for (const { kind } of kinds) {
      expect(["DINE_IN", "ONLINE"]).toContain(kind);
    }
  });
});

describe("Online orders", () => {
  it("creates its own session, order number and printed KOT", async () => {
    const res = await sendOnlineOrder();
    expect(res.status).toBe(201);
    expect(res.body.data.kind).toBe("ONLINE");
    expect(res.body.data.tableSessionId).toBeTruthy();
    // The pseudo-table number is what prints as "Table:" on the ticket.
    expect(res.body.data.table.number).toBe("ONLINE");
    expect(res.body.data.table.kind).toBe("ONLINE");
    expect(res.body.data.order.orderNumber).toBeGreaterThan(0);
    expect(res.body.data.order.kitchenOrderId).toBeTruthy();
    expect(res.body.data.order.kotPrintedAt).not.toBeNull();
  });

  it("keeps two simultaneous online orders as two separate orders and bills", async () => {
    const [first, second] = await Promise.all([sendOnlineOrder(), sendOnlineOrder()]);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);

    expect(first.body.data.tableSessionId).not.toBe(second.body.data.tableSessionId);
    expect(first.body.data.order.orderNumber).not.toBe(second.body.data.order.orderNumber);

    await printOnlineBill(first.body.data.tableSessionId);
    await printOnlineBill(second.body.data.tableSessionId);
    const firstBill = await openBill({ tableSessionId: first.body.data.tableSessionId });
    const secondBill = await openBill({ tableSessionId: second.body.data.tableSessionId });
    expect(firstBill.status).toBe(201);
    expect(secondBill.status).toBe(201);
    expect(firstBill.body.data.bill.id).not.toBe(secondBill.body.data.bill.id);
    expect(firstBill.body.data.bill.billNumber).not.toBe(secondBill.body.data.bill.billNumber);
    // Each bill carries only its own order — nothing merged.
    expect(firstBill.body.data.bill.orders).toHaveLength(1);
    expect(secondBill.body.data.bill.orders).toHaveLength(1);
  });

  it("adds a second round to an existing online order instead of opening another", async () => {
    const first = await sendOnlineOrder();
    const sessionId = first.body.data.tableSessionId;
    const second = await addRound(sessionId);
    expect(second.status).toBe(201);
    expect(second.body.data.tableSessionId).toBe(sessionId);

    const order = await request(app)
      .get(`/api/v1/online-orders/${sessionId}`)
      .set("Authorization", `Bearer ${waiterToken}`);
    expect(order.status).toBe(200);
    expect(order.body.data.session.orders).toHaveLength(2);
  });

  it("carries optional customer and delivery details, and works without any", async () => {
    const withDetails = await sendOnlineOrder(1, {
      customerName: "Achol",
      customerPhone: "0700000000",
      deliveryAddress: "Plot 7, Juba",
      riderInfo: "Rider Deng",
      deliveryNotes: "Call on arrival",
    });
    expect(withDetails.status).toBe(201);
    const detailed = await request(app)
      .get(`/api/v1/online-orders/${withDetails.body.data.tableSessionId}`)
      .set("Authorization", `Bearer ${waiterToken}`);
    expect(detailed.body.data.session.customerName).toBe("Achol");
    expect(detailed.body.data.session.deliveryAddress).toBe("Plot 7, Juba");
    expect(detailed.body.data.session.riderInfo).toBe("Rider Deng");

    const bare = await sendOnlineOrder();
    expect(bare.status).toBe(201);
    const plain = await request(app)
      .get(`/api/v1/online-orders/${bare.body.data.tableSessionId}`)
      .set("Authorization", `Bearer ${waiterToken}`);
    expect(plain.body.data.session.customerName).toBeNull();
  });

  it("edits the details after the order was sent", async () => {
    const created = await sendOnlineOrder();
    const res = await request(app)
      .patch(`/api/v1/online-orders/${created.body.data.tableSessionId}`)
      .set("Authorization", `Bearer ${waiterToken}`)
      .send({ riderInfo: "Rider Nyibol", customerPhone: "0711111111" });
    expect(res.status).toBe(200);
    expect(res.body.data.session.riderInfo).toBe("Rider Nyibol");
  });

  it("lists every open online order", async () => {
    const res = await request(app)
      .get("/api/v1/online-orders")
      .set("Authorization", `Bearer ${waiterToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBeGreaterThan(0);
    expect(res.body.data.every((o: { sessionId: string }) => Boolean(o.sessionId))).toBe(true);
  });

  it("deducts stock exactly like a dine-in sale", async () => {
    const before = await prisma.inventoryItem.findUniqueOrThrow({ where: { id: stockItemId } });
    await sendOnlineOrder(3);
    const after = await prisma.inventoryItem.findUniqueOrThrow({ where: { id: stockItemId } });
    expect(Number(before.quantityOnHand) - Number(after.quantityOnHand)).toBe(3);
  });

  it("refuses an order aimed at the pseudo-table as though it were a table", async () => {
    const pseudo = await prisma.restaurantTable.findUniqueOrThrow({ where: { number: "ONLINE" } });
    const res = await sendTableOrder(pseudo.id, chickenId);
    expect(res.status).toBe(400);
  });
});

describe("Cashier lookup and the floor grid", () => {
  it("finds an online order by number and returns its exact session", async () => {
    const created = await sendOnlineOrder();
    const res = await request(app)
      .get(`/api/v1/orders/search?orderNumber=${created.body.data.order.orderNumber}`)
      .set("Authorization", `Bearer ${cashierToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data.kind).toBe("ONLINE");
    // Not merely the order type — the one session the cashier asked for.
    expect(res.body.data.tableSessionId).toBe(created.body.data.tableSessionId);
  });

  it("still finds a dine-in order by number, unchanged", async () => {
    const created = await sendTableOrder(dineInTableId, chickenId);
    const res = await request(app)
      .get(`/api/v1/orders/search?orderNumber=${created.body.data.order.orderNumber}`)
      .set("Authorization", `Bearer ${cashierToken}`);
    expect(res.body.data.kind).toBe("DINE_IN");
    expect(res.body.data.tableId).toBe(dineInTableId);
  });

  it("refuses to open a bill for the pseudo-table as a whole", async () => {
    const pseudo = await prisma.restaurantTable.findUniqueOrThrow({ where: { number: "ONLINE" } });
    const res = await openBill({ tableId: pseudo.id });
    expect(res.status).toBe(400);
  });

  it("keeps the ONLINE pseudo-table out of the floor grid and never OCCUPIED", async () => {
    await sendOnlineOrder();
    const grid = await request(app).get("/api/v1/tables").set("Authorization", `Bearer ${waiterToken}`);
    expect(grid.status).toBe(200);
    expect(grid.body.data.every((t: { kind: string }) => t.kind === "DINE_IN")).toBe(true);
    expect(grid.body.data.some((t: { number: string }) => t.number === "ONLINE")).toBe(false);

    const pseudo = await prisma.restaurantTable.findUniqueOrThrow({ where: { number: "ONLINE" } });
    expect(pseudo.status).toBe("AVAILABLE");
    // ...so every OCCUPIED table anywhere is a real dine-in one.
    const occupiedDineIn = await prisma.restaurantTable.count({
      where: { status: "OCCUPIED", kind: "DINE_IN" },
    });
    const occupiedAnywhere = await prisma.restaurantTable.count({ where: { status: "OCCUPIED" } });
    expect(occupiedDineIn).toBe(occupiedAnywhere);
  });

  it("still reuses one open session per dine-in table and marks it OCCUPIED", async () => {
    const table = await prisma.restaurantTable.create({ data: { number: "OL-02", capacity: 2 } });
    const first = await sendTableOrder(table.id, chickenId);
    const second = await sendTableOrder(table.id, chickenId);

    expect(first.body.data.tableSessionId).toBe(second.body.data.tableSessionId);
    expect(first.body.data.kind).toBe("DINE_IN");
    const after = await prisma.restaurantTable.findUniqueOrThrow({ where: { id: table.id } });
    expect(after.status).toBe("OCCUPIED");
  });
});

describe("Online bill, payment and reconciliation", () => {
  it("prints, locks and gates a reprint exactly like a table bill", async () => {
    const created = await sendOnlineOrder();
    const sessionId = created.body.data.tableSessionId;

    const first = await printOnlineBill(sessionId);
    expect(first.status).toBe(200);
    expect(first.body.data.success).toBe(true);
    expect(first.body.data.onlineOrder.session.billPrintedAt).not.toBeNull();

    // Bill lock: no more rounds once the bill is printed.
    const blocked = await addRound(sessionId);
    expect(blocked.status).toBe(409);

    // A waiter may never reprint at all — BILL_REPRINT is manager/owner
    // only, and that check comes first, so a waiter's second press is 403
    // whether or not they claim to have confirmed. Exactly the table
    // behaviour (tableService.printBill), reached by the session route.
    const waiterSecondPress = await printOnlineBill(sessionId);
    expect(waiterSecondPress.status).toBe(403);
    const waiterReprint = await request(app)
      .post(`/api/v1/online-orders/${sessionId}/bill/print`)
      .set("Authorization", `Bearer ${waiterToken}`)
      .send({ reprint: true, reason: "Customer lost the bill" });
    expect(waiterReprint.status).toBe(403);

    // A manager gets the real reprint gate: refused without confirmation...
    const unconfirmed = await request(app)
      .post(`/api/v1/online-orders/${sessionId}/bill/print`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({});
    expect(unconfirmed.status).toBe(409);
    expect(unconfirmed.body.error.code).toBe("BILL_ALREADY_PRINTED");

    // ...and allowed once they confirm with a reason, which is recorded.
    const confirmed = await request(app)
      .post(`/api/v1/online-orders/${sessionId}/bill/print`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ reprint: true, reason: "Customer lost the bill" });
    expect(confirmed.status).toBe(200);
    const session = await prisma.tableSession.findUniqueOrThrow({ where: { id: sessionId } });
    expect(session.billReprintCount).toBe(1);
  });

  it("settles with Paid Online without touching any drawer rail", async () => {
    const created = await sendOnlineOrder();
    const sessionId = created.body.data.tableSessionId;
    await printOnlineBill(sessionId);
    const bill = await openBill({ tableSessionId: sessionId });
    expect(bill.body.data.bill.kind).toBe("ONLINE");

    const shift = await request(app)
      .post("/api/v1/shifts")
      .set("Authorization", `Bearer ${cashierToken}`)
      .send({ openingCash: 0 });
    expect(shift.status).toBe(201);
    shiftId = shift.body.data.id;

    const before = await shiftBalance();
    expect(before.status).toBe(200);

    const paid = await pay(bill.body.data.bill.id, Number(bill.body.data.bill.total), "ONLINE");
    expect(paid.status).toBe(201);

    const after = await shiftBalance();

    // The platform collected this money: expected cash must not move, and no
    // rail may be told to count anything new — otherwise the cashier closes
    // short by exactly the online total.
    expect(after.body.data.expectedCash).toBe(before.body.data.expectedCash);
    for (const key of ["CASH", "MPESA_PAYBILL", "MPESA_SEND_MONEY", "MPESA_POCHI", "MPESA_ONLINE", "CARD"]) {
      expect(railExpected(after.body.data, key)).toBe(railExpected(before.body.data, key));
    }

    // ...while the sale itself completed in the ordinary way, receipt and all.
    expect(paid.body.data.receipt.id).toBeTruthy();
    const session = await prisma.tableSession.findUniqueOrThrow({ where: { id: sessionId } });
    expect(session.closedAt).not.toBeNull();
    const finalBill = await prisma.bill.findUniqueOrThrow({ where: { id: bill.body.data.bill.id } });
    expect(finalBill.status).toBe("PAID");
  });

  it("still settles an online order with an ordinary cash payment when it is paid at the counter", async () => {
    const created = await sendOnlineOrder();
    const sessionId = created.body.data.tableSessionId;
    await printOnlineBill(sessionId);
    const bill = await openBill({ tableSessionId: sessionId });
    const total = Number(bill.body.data.bill.total);

    const before = await shiftBalance();
    const paid = await pay(bill.body.data.bill.id, total, "CASH");
    expect(paid.status).toBe(201);
    const after = await shiftBalance();

    // Cash really is drawer money — expected cash rises by the total.
    expect(Number(after.body.data.expectedCash) - Number(before.body.data.expectedCash)).toBeCloseTo(
      total,
      2
    );
  });

  it("counts an online order's printed-but-unpaid bill in the pending bills list", async () => {
    const created = await sendOnlineOrder();
    await printOnlineBill(created.body.data.tableSessionId);
    const pending = await request(app)
      .get("/api/v1/bills/pending-printed")
      .set("Authorization", `Bearer ${cashierToken}`);
    expect(pending.status).toBe(200);
    const row = pending.body.data.find(
      (r: { tableSessionId: string }) => r.tableSessionId === created.body.data.tableSessionId
    );
    expect(row).toBeTruthy();
    expect(row.kind).toBe("ONLINE");
  });
});

describe("Reports", () => {
  it("keeps the order-type report behind the existing VIEW_REPORTS permission", async () => {
    const res = await request(app)
      .get("/api/v1/reports/order-types")
      .set("Authorization", `Bearer ${cashierToken}`);
    expect(res.status).toBe(403);
  });

  it("reports Dine-In and Online as the only two order types", async () => {
    const res = await request(app)
      .get("/api/v1/reports/order-types")
      .set("Authorization", `Bearer ${ownerToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data.map((r: { kind: string }) => r.kind)).toEqual(["DINE_IN", "ONLINE"]);
    for (const kind of ["DINE_IN", "ONLINE"]) {
      const row = res.body.data.find((r: { kind: string }) => r.kind === kind);
      expect(row.orderCount).toBeGreaterThan(0);
      expect(Number(row.total)).toBeGreaterThan(0);
    }
  });
});

/**
 * Where an online order's money actually arrived (§ Online payment tracking,
 * 2026-09-18).
 *
 * An online order can be settled any of the four ways, and the method the
 * cashier records is what decides the balance it lands in. The property under
 * test throughout: cash/M-Pesa/card on an online order behave exactly like
 * the same payment on a dine-in bill — they are counter money — while only
 * "Paid Online" stays off every drawer rail.
 */
describe("Online orders record where the money was received", () => {
  /** Settles one fresh online order with a given method and returns the bill. */
  async function settleOnlineOrderWith(methodCode: string, amount?: number) {
    const created = await sendOnlineOrder();
    const sessionId = created.body.data.tableSessionId;
    await printOnlineBill(sessionId);
    const bill = await openBill({ tableSessionId: sessionId });
    const total = Number(bill.body.data.bill.total);
    const paid = await pay(bill.body.data.bill.id, amount ?? total, methodCode);
    return { sessionId, billId: bill.body.data.bill.id, total, paid };
  }

  async function balances() {
    const res = await request(app)
      .get("/api/v1/finance/payment-balances")
      .set("Authorization", `Bearer ${ownerToken}`);
    return res;
  }

  it("accepts all four payment methods on an online order", async () => {
    for (const methodCode of ["CASH", "MPESA", "CARD", "ONLINE"]) {
      const { paid } = await settleOnlineOrderWith(methodCode);
      expect(paid.status).toBe(201);
      expect(paid.body.data.payment.methodCode).toBe(methodCode);
      // The receipt carries the method, so the customer's copy says how it
      // was paid — this is what prints as "Payment: ..." on the ticket.
      expect(paid.body.data.receipt.id).toBeTruthy();
    }
  });

  it("puts an online order paid in CASH into the Cash balance, not Online Paid", async () => {
    const before = await balances();
    const { total } = await settleOnlineOrderWith("CASH");
    const after = await balances();

    expect(Number(after.body.data.cash) - Number(before.body.data.cash)).toBeCloseTo(total, 2);
    expect(after.body.data.onlinePaid).toBe(before.body.data.onlinePaid);
    // Total Revenue is the three drawer rails, so cash at the door moves it.
    expect(Number(after.body.data.total) - Number(before.body.data.total)).toBeCloseTo(total, 2);
  });

  it("puts an online order paid by M-PESA into the M-Pesa balance", async () => {
    const before = await balances();
    const { total } = await settleOnlineOrderWith("MPESA");
    const after = await balances();

    expect(Number(after.body.data.mpesa) - Number(before.body.data.mpesa)).toBeCloseTo(total, 2);
    expect(after.body.data.cash).toBe(before.body.data.cash);
    expect(after.body.data.onlinePaid).toBe(before.body.data.onlinePaid);
  });

  it("puts an online order paid by CARD into the Card balance", async () => {
    const before = await balances();
    const { total } = await settleOnlineOrderWith("CARD");
    const after = await balances();

    expect(Number(after.body.data.card) - Number(before.body.data.card)).toBeCloseTo(total, 2);
    expect(after.body.data.cash).toBe(before.body.data.cash);
    expect(after.body.data.onlinePaid).toBe(before.body.data.onlinePaid);
  });

  it("keeps PAID ONLINE in its own total, out of Cash/M-Pesa/Card but inside Total Revenue", async () => {
    const before = await balances();
    const { total } = await settleOnlineOrderWith("ONLINE");
    const after = await balances();

    expect(Number(after.body.data.onlinePaid) - Number(before.body.data.onlinePaid)).toBeCloseTo(total, 2);
    // The platform holds it, so it is in none of the three counted balances.
    expect(after.body.data.cash).toBe(before.body.data.cash);
    expect(after.body.data.mpesa).toBe(before.body.data.mpesa);
    expect(after.body.data.card).toBe(before.body.data.card);
    // It is still revenue, though, and Total Revenue says so (2026-09-19 —
    // it used to be left out, understating revenue by the whole figure).
    expect(Number(after.body.data.total) - Number(before.body.data.total)).toBeCloseTo(total, 2);
    expect(Number(after.body.data.total)).toBeCloseTo(
      Number(after.body.data.cash) +
        Number(after.body.data.mpesa) +
        Number(after.body.data.card) +
        Number(after.body.data.onlinePaid),
      2
    );
  });
});

describe("Online payments reconcile and report without double-counting", () => {
  async function shiftBalanceFor(id: string) {
    return request(app).get(`/api/v1/shifts/${id}/balance`).set("Authorization", `Bearer ${cashierToken}`);
  }

  it("counts an online order paid in cash in the drawer, and one paid online not at all", async () => {
    // A shift is already open from the reconciliation tests above.
    const before = await shiftBalanceFor(shiftId);

    // Cash at the door IS drawer money — expected cash must rise.
    const cashOrder = await sendOnlineOrder();
    await printOnlineBill(cashOrder.body.data.tableSessionId);
    const cashBill = await openBill({ tableSessionId: cashOrder.body.data.tableSessionId });
    const cashTotal = Number(cashBill.body.data.bill.total);
    expect((await pay(cashBill.body.data.bill.id, cashTotal, "CASH")).status).toBe(201);

    const afterCash = await shiftBalanceFor(shiftId);
    expect(Number(afterCash.body.data.expectedCash) - Number(before.body.data.expectedCash)).toBeCloseTo(
      cashTotal,
      2
    );

    // Paid on the platform is NOT — no rail may move at all.
    const onlineOrder = await sendOnlineOrder();
    await printOnlineBill(onlineOrder.body.data.tableSessionId);
    const onlineBill = await openBill({ tableSessionId: onlineOrder.body.data.tableSessionId });
    expect(
      (await pay(onlineBill.body.data.bill.id, Number(onlineBill.body.data.bill.total), "ONLINE")).status
    ).toBe(201);

    const afterOnline = await shiftBalanceFor(shiftId);
    expect(afterOnline.body.data.expectedCash).toBe(afterCash.body.data.expectedCash);
    for (const key of ["CASH", "MPESA_PAYBILL", "MPESA_SEND_MONEY", "MPESA_POCHI", "MPESA_ONLINE", "CARD"]) {
      expect(railExpected(afterOnline.body.data, key)).toBe(railExpected(afterCash.body.data, key));
    }
  });

  it("reports where online money arrived, as a subset of the day's takings", async () => {
    const report = await request(app)
      .get("/api/v1/reports/online-payments")
      .set("Authorization", `Bearer ${ownerToken}`);
    expect(report.status).toBe(200);

    // Every method is present, including zeroes, and only ONLINE is off-counter.
    expect(report.body.data.map((r: { methodCode: string }) => r.methodCode)).toEqual([
      "CASH",
      "MPESA",
      "CARD",
      "ONLINE",
    ]);
    const byCode = Object.fromEntries(
      report.body.data.map((r: { methodCode: string }) => [r.methodCode, r])
    );
    expect(byCode.ONLINE.isOffCounter).toBe(true);
    expect(byCode.CASH.isOffCounter).toBe(false);
    // The earlier tests settled online orders on all four methods.
    for (const code of ["CASH", "MPESA", "CARD", "ONLINE"]) {
      expect(byCode[code].count).toBeGreaterThan(0);
      expect(Number(byCode[code].total)).toBeGreaterThan(0);
    }

    // No double-counting: online takings are a SUBSET of the day's payments,
    // never an addition to them.
    const summary = await request(app)
      .get("/api/v1/reports/daily")
      .set("Authorization", `Bearer ${ownerToken}`);
    const onlineTakings = report.body.data.reduce(
      (sum: number, r: { total: string }) => sum + Number(r.total),
      0
    );
    expect(onlineTakings).toBeLessThanOrEqual(Number(summary.body.data.totalSales) + 0.005);

    // And the day's payment breakdown counts each method exactly once,
    // with online-cash folded into CASH rather than given a row of its own.
    const codes = summary.body.data.paymentBreakdown.map((r: { methodCode: string }) => r.methodCode);
    expect(new Set(codes).size).toBe(codes.length);
    expect(codes).toContain("CASH");
    expect(codes).toContain("ONLINE");
  });

  it("shows on the order itself how it has been paid so far", async () => {
    const created = await sendOnlineOrder();
    const sessionId = created.body.data.tableSessionId;
    await printOnlineBill(sessionId);
    const bill = await openBill({ tableSessionId: sessionId });
    // Part-pay so the order stays open and keeps showing in the list. The
    // cashier tapped a specific M-Pesa rail, so that is what should show —
    // not the bare method name.
    const part = Number(bill.body.data.bill.total) / 2;
    expect((await pay(bill.body.data.bill.id, part, "MPESA", "M-Pesa Paybill")).status).toBe(201);

    const list = await request(app)
      .get("/api/v1/online-orders")
      .set("Authorization", `Bearer ${waiterToken}`);
    const row = list.body.data.find((o: { sessionId: string }) => o.sessionId === sessionId);
    expect(row).toBeTruthy();
    expect(row.paymentMethods).toEqual(["M-Pesa Paybill"]);
  });

  it("falls back to the method's own name when no channel was tapped", async () => {
    const created = await sendOnlineOrder();
    const sessionId = created.body.data.tableSessionId;
    await printOnlineBill(sessionId);
    const bill = await openBill({ tableSessionId: sessionId });
    const part = Number(bill.body.data.bill.total) / 2;
    expect((await pay(bill.body.data.bill.id, part, "CASH")).status).toBe(201);

    const list = await request(app)
      .get("/api/v1/online-orders")
      .set("Authorization", `Bearer ${waiterToken}`);
    const row = list.body.data.find((o: { sessionId: string }) => o.sessionId === sessionId);
    expect(row.paymentMethods).toEqual(["Cash"]);
  });

  it("leaves dine-in payment behaviour untouched", async () => {
    const table = await prisma.restaurantTable.create({ data: { number: "OL-DI", capacity: 2 } });
    await sendTableOrder(table.id, chickenId);
    await printTableBill(table.id);
    const bill = await openBill({ tableId: table.id });
    expect(bill.body.data.bill.kind).toBe("DINE_IN");

    const before = await request(app)
      .get("/api/v1/finance/payment-balances")
      .set("Authorization", `Bearer ${ownerToken}`);
    const total = Number(bill.body.data.bill.total);
    expect((await pay(bill.body.data.bill.id, total, "CASH")).status).toBe(201);
    const after = await request(app)
      .get("/api/v1/finance/payment-balances")
      .set("Authorization", `Bearer ${ownerToken}`);

    expect(Number(after.body.data.cash) - Number(before.body.data.cash)).toBeCloseTo(total, 2);
    expect(after.body.data.onlinePaid).toBe(before.body.data.onlinePaid);

    // A dine-in bill never appears in the online-payments report.
    const report = await request(app)
      .get("/api/v1/reports/online-payments")
      .set("Authorization", `Bearer ${ownerToken}`);
    const onlineCashBefore = report.body.data.find(
      (r: { methodCode: string }) => r.methodCode === "CASH"
    ).total;
    expect(Number(onlineCashBefore)).toBeGreaterThan(0);
    expect(Number(onlineCashBefore)).toBeLessThan(Number(after.body.data.cash));
  });
});
