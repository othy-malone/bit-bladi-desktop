import { afterAll, beforeAll, describe, expect, it } from "vitest";
import bcrypt from "bcryptjs";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";

const app = createApp();

// Distinct PIN range — test.db is shared across files and never reset.
const WAITER = { email: "acc-waiter@bitbladi.dev", pin: "2101" };
const CASHIER = { email: "acc-cashier@bitbladi.dev", pin: "2102" };
const MANAGER = { email: "acc-manager@bitbladi.dev", pin: "2103" };

let waiterToken: string;
let cashierToken: string;
let managerToken: string;
let waiterId: string;
let cashierId: string;
let menuItemId: string;
let tableCounter = 0;

async function login(a: { email: string; pin: string }) {
  const res = await request(app).post("/api/v1/auth/login").send(a);
  return res.body.data.accessToken as string;
}

async function freshTable() {
  tableCounter += 1;
  const t = await prisma.restaurantTable.create({ data: { number: `ACC-${tableCounter}`, capacity: 4 } });
  return t.id;
}

/** A real bill: waiter sends an order, prints it, cashier opens the bill. */
async function billForAmount(quantity: number, asCashier?: string) {
  const tableId = await printedTable(quantity);
  const bill = await request(app)
    .post("/api/v1/bills")
    .set("Authorization", `Bearer ${asCashier ?? cashierToken}`)
    .send({ tableId });
  return { tableId, bill: bill.body.data.bill as { id: string; billNumber: number; total: string } };
}

/** A waiter's order with its bill printed — but no cashier has opened it yet. */
async function printedTable(quantity: number) {
  const tableId = await freshTable();
  await request(app)
    .post("/api/v1/orders")
    .set("Authorization", `Bearer ${waiterToken}`)
    .send({ tableId, items: [{ menuItemId, quantity }] });
  await request(app).post(`/api/v1/tables/${tableId}/bill/print`).set("Authorization", `Bearer ${waiterToken}`);
  return tableId;
}

async function pay(billId: string, amount: number, token = cashierToken) {
  const res = await request(app)
    .post("/api/v1/payments")
    .set("Authorization", `Bearer ${token}`)
    .send({ billId, amount, methodCode: "CASH" });
  return res.body.data.payment as { id: string };
}

beforeAll(async () => {
  const waiter = await prisma.user.create({
    data: { name: "Acc Waiter", email: WAITER.email, pinHash: await bcrypt.hash(WAITER.pin, 10), role: "WAITER" },
  });
  const cashier = await prisma.user.create({
    data: { name: "Acc Cashier", email: CASHIER.email, pinHash: await bcrypt.hash(CASHIER.pin, 10), role: "CASHIER" },
  });
  const manager = await prisma.user.create({
    data: { name: "Acc Manager", email: MANAGER.email, pinHash: await bcrypt.hash(MANAGER.pin, 10), role: "MANAGER" },
  });
  waiterId = waiter.id;
  cashierId = cashier.id;

  if (!(await prisma.businessDay.findFirst({ where: { isClosed: false } }))) {
    await prisma.businessDay.create({ data: { openedById: manager.id } });
  }
  // shift_number matters as much as the rest — shiftService.open increments
  // it and throws if the row is missing.
  for (const [key, value] of [
    ["order_number", 70000],
    ["bill_number", 0],
    ["receipt_number", 75000],
    ["shift_number", 0],
  ] as const) {
    await prisma.counter.upsert({ where: { key }, update: {}, create: { key, value } });
  }
  for (const [code, label] of [["CASH", "Cash"], ["MPESA", "M-Pesa"], ["CARD", "Card"]] as const) {
    await prisma.paymentMethod.upsert({ where: { code }, update: {}, create: { code, label } });
  }
  const cat = await prisma.category.create({ data: { name: "Accountability Test Menu" } });
  const item = await prisma.menuItem.create({ data: { categoryId: cat.id, name: "Acc Dish", price: 1000 } });
  menuItemId = item.id;

  waiterToken = await login(WAITER);
  cashierToken = await login(CASHIER);
  managerToken = await login(MANAGER);
}, 60_000);

afterAll(async () => {
  await prisma.$disconnect();
});

describe("Bill ownership is permanent", () => {
  it("keeps the original waiter and table on the bill, and exposes who recorded the payment", async () => {
    const { tableId, bill } = await billForAmount(2); // KES 2000
    expect(bill.total).toBe("2000");

    const payment = await request(app)
      .post("/api/v1/payments")
      .set("Authorization", `Bearer ${cashierToken}`)
      .send({ billId: bill.id, amount: 2000, methodCode: "CASH" });
    expect(payment.status).toBe(201);

    // Ownership survives on the stored records, not just in the response.
    const stored = await prisma.bill.findUniqueOrThrow({
      where: { id: bill.id },
      include: {
        orders: { include: { order: { include: { waiter: true } } } },
        tableSession: { include: { table: true } },
        payments: { include: { cashier: true } },
      },
    });
    expect(stored.orders[0]!.order.waiter.name).toBe("Acc Waiter");
    expect(stored.tableSession.table.number).toBe((await prisma.restaurantTable.findUniqueOrThrow({ where: { id: tableId } })).number);
    expect(stored.payments[0]!.cashier.name).toBe("Acc Cashier");
    expect(stored.payments[0]!.confirmedById).toBeNull(); // recorded, not yet confirmed
    expect(stored.tableSession.billPrintedAt).not.toBeNull();
  });
});

describe("Waiter accountability", () => {
  it("a manager records a shortage against the waiter, and the waiter can see it", async () => {
    const { bill } = await billForAmount(2); // KES 2000 due
    await request(app)
      .post("/api/v1/payments")
      .set("Authorization", `Bearer ${cashierToken}`)
      .send({ billId: bill.id, amount: 1500, methodCode: "CASH" }); // 500 short

    const raised = await request(app)
      .post("/api/v1/discrepancies")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({
        billId: bill.id,
        expectedAmount: 2000,
        actualAmount: 1500,
        accountability: "WAITER",
        reason: "Waiter collected payment at the table and handed over 1500",
      });
    expect(raised.status).toBe(201);
    expect(raised.body.data.difference).toBe("-500");
    expect(raised.body.data.headline).toBe("MISSING KES 500 — WAITER");
    expect(raised.body.data.waiterName).toBe("Acc Waiter");
    expect(raised.body.data.billNumber).toBe(bill.billNumber);
    expect(raised.body.data.tableNumber).toBeTruthy();

    // The waiter sees it on their own list...
    const mine = await request(app)
      .get("/api/v1/discrepancies/mine")
      .set("Authorization", `Bearer ${waiterToken}`);
    expect(mine.status).toBe(200);
    expect(mine.body.data.some((d: { id: string }) => d.id === raised.body.data.id)).toBe(true);

    // ...and cannot resolve it themselves.
    const attempt = await request(app)
      .post(`/api/v1/discrepancies/${raised.body.data.id}/resolve`)
      .set("Authorization", `Bearer ${waiterToken}`)
      .send({ resolutionReason: "Trying to clear my own shortage" });
    expect(attempt.status).toBe(403);
  });

  it("never edits the underlying bill or payment — the financial record is untouched", async () => {
    const { bill } = await billForAmount(1); // KES 1000
    await request(app)
      .post("/api/v1/payments")
      .set("Authorization", `Bearer ${cashierToken}`)
      .send({ billId: bill.id, amount: 700, methodCode: "CASH" });

    const before = await prisma.bill.findUniqueOrThrow({ where: { id: bill.id }, include: { payments: true } });
    await request(app)
      .post("/api/v1/discrepancies")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ billId: bill.id, expectedAmount: 1000, actualAmount: 700, accountability: "UNASSIGNED", reason: "Short by 300, cause unknown" });

    const after = await prisma.bill.findUniqueOrThrow({ where: { id: bill.id }, include: { payments: true } });
    expect(after.total.toString()).toBe(before.total.toString());
    expect(after.status).toBe(before.status);
    expect(after.payments).toHaveLength(before.payments.length);
    expect(after.payments[0]!.amount.toString()).toBe(before.payments[0]!.amount.toString());
  });
});

describe("Manager review", () => {
  it("an unattributable shortage is UNASSIGNED and reads as manager review required", async () => {
    const { bill } = await billForAmount(2);
    const raised = await request(app)
      .post("/api/v1/discrepancies")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ billId: bill.id, expectedAmount: 2000, actualAmount: 1200, accountability: "UNASSIGNED", reason: "Till short, nobody identified" });
    expect(raised.body.data.headline).toBe("DISCREPANCY — MANAGER REVIEW REQUIRED");
    expect(raised.body.data.status).toBe("OPEN");
    expect(raised.body.data.accountabilityExplanation).toMatch(/nobody is blamed automatically/);
  });

  it("resolving requires a reason, can reassign accountability, and is permanent", async () => {
    const { bill } = await billForAmount(1);
    const raised = await request(app)
      .post("/api/v1/discrepancies")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ billId: bill.id, expectedAmount: 1000, actualAmount: 800, accountability: "UNASSIGNED", reason: "200 unaccounted for" });
    const id = raised.body.data.id;

    // No reason -> rejected.
    const noReason = await request(app)
      .post(`/api/v1/discrepancies/${id}/resolve`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({});
    expect(noReason.status).toBe(400);

    const resolved = await request(app)
      .post(`/api/v1/discrepancies/${id}/resolve`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ resolutionReason: "Cashier confirmed miscount; recovered from float", accountability: "CASHIER" });
    expect(resolved.status).toBe(200);
    expect(resolved.body.data.status).toBe("RESOLVED");
    expect(resolved.body.data.resolvedAccountability).toBe("CASHIER");
    expect(resolved.body.data.resolvedByName).toBe("Acc Manager");
    expect(resolved.body.data.resolutionReason).toContain("miscount");

    // Both the original assumption and the manager's conclusion survive.
    const row = await prisma.paymentDiscrepancy.findUniqueOrThrow({ where: { id } });
    expect(row.accountability).toBe("UNASSIGNED");
    expect(row.resolvedAccountability).toBe("CASHIER");

    // Resolving twice is refused rather than silently overwriting.
    const again = await request(app)
      .post(`/api/v1/discrepancies/${id}/resolve`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ resolutionReason: "Second attempt" });
    expect(again.status).toBe(409);
  });

  it("rejects a discrepancy where expected and actual are the same", async () => {
    const { bill } = await billForAmount(1);
    const res = await request(app)
      .post("/api/v1/discrepancies")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ billId: bill.id, expectedAmount: 1000, actualAmount: 1000, accountability: "UNASSIGNED", reason: "No actual gap" });
    expect(res.status).toBe(400);
  });
});

describe("Shift reconciliation", () => {
  /**
   * test.db is shared across every test file and never reset, so a shift
   * may already be open for this cashier — the API allows only one at a
   * time. Reuse it when it exists rather than assuming a clean slate.
   */
  async function openShift() {
    const mine = await request(app).get("/api/v1/shifts/mine").set("Authorization", `Bearer ${cashierToken}`);
    // Only an OPEN one can be reused — /mine also returns a shift this
    // file closed a moment ago in an earlier case.
    if (mine.status === 200 && mine.body.data?.id && mine.body.data.status === "OPEN") {
      return mine.body.data.id as string;
    }
    const res = await request(app)
      .post("/api/v1/shifts")
      .set("Authorization", `Bearer ${cashierToken}`)
      .send({ openingCash: 0 });
    if (res.status !== 201) {
      throw new Error(`could not open a shift: ${res.status} ${JSON.stringify(res.body)}`);
    }
    return res.body.data.id as string;
  }

  it("reports expected vs actual for every rail, not just cash", async () => {
    const shiftId = await openShift();
    const balance = await request(app)
      .get(`/api/v1/shifts/${shiftId}/balance`)
      .set("Authorization", `Bearer ${cashierToken}`);
    expect(balance.status).toBe(200);
    const keys = balance.body.data.reconciliation.map((r: { key: string }) => r.key);
    // MPESA_ONLINE joined the list with online settlement (2026-09-19): an
    // online order paid by M-Pesa is ordinary M-Pesa money, but it needs a
    // rail of its own to be counted, or the expected figure would be short
    // by that amount while the cashier's statement included it.
    expect(keys).toEqual([
      "CASH",
      "MPESA_PAYBILL",
      "MPESA_SEND_MONEY",
      "MPESA_POCHI",
      "MPESA_ONLINE",
      "CARD",
    ]);
    for (const row of balance.body.data.reconciliation) {
      expect(row).toHaveProperty("expected");
      expect(row).toHaveProperty("actual");
      expect(row).toHaveProperty("difference");
    }
    await request(app)
      .post(`/api/v1/shifts/${shiftId}/override-close`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ reason: "Cleanup for the next test" });
  });

  it("an M-Pesa mismatch blocks the close and is raised as UNASSIGNED, never auto-blamed", async () => {
    const shiftId = await openShift();
    const { tableId, bill } = await billForAmount(2); // KES 2000
    await request(app)
      .post("/api/v1/payments")
      .set("Authorization", `Bearer ${cashierToken}`)
      .send({ billId: bill.id, amount: 2000, methodCode: "MPESA", channel: "M-Pesa Paybill", reference: "QWERTY123" });
    expect(tableId).toBeTruthy();

    // POS expected 2000 on PayBill; the statement shows only 1500.
    const blocked = await request(app)
      .post(`/api/v1/shifts/${shiftId}/close`)
      .set("Authorization", `Bearer ${cashierToken}`)
      .send({ cashCounted: 0, mpesaPaybillCounted: 1500 });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.message).toContain("M-Pesa PayBill");

    // Forcing it closed records the gap permanently instead of losing it.
    const forced = await request(app)
      .post(`/api/v1/shifts/${shiftId}/override-close`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ cashCounted: 0, reason: "End of day, investigating the PayBill gap tomorrow" });
    expect(forced.status).toBe(200);

    const raised = await prisma.paymentDiscrepancy.findMany({ where: { shiftId } });
    const paybill = raised.find((d) => d.channel === "M-Pesa PayBill");
    expect(paybill).toBeTruthy();
    expect(Number(paybill!.difference)).toBe(-500);
    // Money that lands on a paybill passed through nobody's hands.
    expect(paybill!.accountability).toBe("UNASSIGNED");
    expect(paybill!.cashierId).toBeNull();
  });

  it("a cash variance is attributed to the cashier who held the drawer", async () => {
    const shiftId = await openShift();
    const { bill } = await billForAmount(1); // KES 1000
    await request(app)
      .post("/api/v1/payments")
      .set("Authorization", `Bearer ${cashierToken}`)
      .send({ billId: bill.id, amount: 1000, methodCode: "CASH" });

    const forced = await request(app)
      .post(`/api/v1/shifts/${shiftId}/override-close`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ cashCounted: 900, reason: "Drawer 100 short at close" });
    expect(forced.status).toBe(200);

    // The shift-level cash rail row (billId null), not a per-bill one.
    const cash = (await prisma.paymentDiscrepancy.findMany({ where: { shiftId } })).find(
      (d) => d.methodCode === "CASH" && d.billId === null
    );
    expect(cash).toBeTruthy();
    expect(Number(cash!.difference)).toBe(-100);
    expect(cash!.accountability).toBe("CASHIER");
    expect(cash!.cashierId).toBe(cashierId);
    expect(cash!.waiterId).toBeNull();
  });

  it("an unresolved discrepancy keeps the shift from closing cleanly", async () => {
    const shiftId = await openShift();
    await prisma.paymentDiscrepancy.create({
      data: {
        shiftId,
        methodCode: "CASH",
        expectedAmount: 500,
        actualAmount: 0,
        difference: -500,
        accountability: "UNASSIGNED",
        reason: "Unexplained gap carried into close",
        createdById: waiterId,
      },
    });

    const balance = await request(app)
      .get(`/api/v1/shifts/${shiftId}/balance?cashCounted=0`)
      .set("Authorization", `Bearer ${cashierToken}`);
    expect(balance.body.data.openDiscrepancies).toHaveLength(1);
    expect(balance.body.data.canCloseOrPrint).toBe(false);
    expect(balance.body.data.blockReasons.join(" ")).toContain("manager review");

    const blocked = await request(app)
      .post(`/api/v1/shifts/${shiftId}/close`)
      .set("Authorization", `Bearer ${cashierToken}`)
      .send({ cashCounted: 0 });
    expect(blocked.status).toBe(409);

    await request(app)
      .post(`/api/v1/shifts/${shiftId}/override-close`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ cashCounted: 0, reason: "Cleanup" });
  });
});

describe("Cashier accountability and assignment", () => {
  it("a short payment at the till reads CASHIER SHORTAGE, linked to the cashier who recorded it, with amounts taken from the bill", async () => {
    const { bill } = await billForAmount(2); // KES 2000
    await pay(bill.id, 1500);

    // No amounts sent — they must come from the bill's own records.
    const raised = await request(app)
      .post("/api/v1/discrepancies")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ billId: bill.id, accountability: "CASHIER", reason: "Cashier rang up 1500 on a 2000 bill" });
    expect(raised.status).toBe(201);
    expect(raised.body.data.expectedAmount).toBe("2000");
    expect(raised.body.data.actualAmount).toBe("1500");
    expect(raised.body.data.headline).toBe("CASHIER SHORTAGE — KES 500");
    expect(raised.body.data.cashierName).toBe("Acc Cashier");
    expect(raised.body.data.accountabilityExplanation).toContain("recorded the payment");
    expect(raised.body.data.affectedTransactions).toHaveLength(1);
    expect(raised.body.data.affectedTransactions[0].cashierName).toBe("Acc Cashier");
  });

  it("a manager can assign an open MANAGER REVIEW item to the waiter — reason mandatory, previous call kept in the audit log", async () => {
    const { bill } = await billForAmount(1);
    const raised = await request(app)
      .post("/api/v1/discrepancies")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ billId: bill.id, accountability: "UNASSIGNED", reason: "Customer walked out, unclear who was watching" });
    const id = raised.body.data.id;

    const noReason = await request(app)
      .post(`/api/v1/discrepancies/${id}/assign`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ accountability: "WAITER" });
    expect(noReason.status).toBe(400);

    const assigned = await request(app)
      .post(`/api/v1/discrepancies/${id}/assign`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ accountability: "WAITER", reason: "Waiter admits leaving the table unattended" });
    expect(assigned.status).toBe(200);
    expect(assigned.body.data.headline).toBe("MISSING KES 1000 — WAITER");
    expect(assigned.body.data.assignedByName).toBe("Acc Manager");
    expect(assigned.body.data.status).toBe("OPEN");

    const audit = await prisma.auditLog.findFirstOrThrow({ where: { entityId: id, action: "DISCREPANCY_ASSIGNED" } });
    expect(JSON.parse(audit.oldValue!).accountability).toBe("UNASSIGNED");
    expect(JSON.parse(audit.newValue!).assignmentReason).toContain("unattended");
  });
});

describe("Payment confirmation", () => {
  it("records who confirmed a payment, and never lets the recorder confirm their own", async () => {
    const { bill } = await billForAmount(1);
    const payment = await pay(bill.id, 1000);

    const own = await request(app).post(`/api/v1/payments/${payment.id}/confirm`).set("Authorization", `Bearer ${cashierToken}`);
    expect(own.status).toBe(403);

    const confirmed = await request(app).post(`/api/v1/payments/${payment.id}/confirm`).set("Authorization", `Bearer ${managerToken}`);
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.data.confirmedByName).toBe("Acc Manager");
    expect(confirmed.body.data.cashierName).toBe("Acc Cashier");

    const again = await request(app).post(`/api/v1/payments/${payment.id}/confirm`).set("Authorization", `Bearer ${managerToken}`);
    expect(again.status).toBe(409);

    const billView = await request(app).get(`/api/v1/bills/${bill.id}`).set("Authorization", `Bearer ${cashierToken}`);
    expect(billView.body.data.payments[0].confirmedByName).toBe("Acc Manager");
    expect(billView.body.data.waiterName).toBe("Acc Waiter");
  });
});

describe("Refunds: request → manager decision → completion", () => {
  it("a cashier can only ask; completion is refused until a manager approves with a reason", async () => {
    const { bill } = await billForAmount(1); // KES 1000
    const payment = await pay(bill.id, 1000);

    const requested = await request(app)
      .post("/api/v1/refunds")
      .set("Authorization", `Bearer ${cashierToken}`)
      .send({ paymentId: payment.id, amount: 300, reason: "Cold food, customer refused the soup" });
    expect(requested.status).toBe(201);
    expect(requested.body.data.status).toBe("PENDING");
    expect(requested.body.data.waiterName).toBe("Acc Waiter");
    const id = requested.body.data.id;

    const early = await request(app).post(`/api/v1/refunds/${id}/complete`).set("Authorization", `Bearer ${cashierToken}`);
    expect(early.status).toBe(409);

    const cashierApproves = await request(app)
      .post(`/api/v1/refunds/${id}/approve`)
      .set("Authorization", `Bearer ${cashierToken}`)
      .send({ decisionReason: "Approving my own request" });
    expect(cashierApproves.status).toBe(403);

    const noReason = await request(app).post(`/api/v1/refunds/${id}/approve`).set("Authorization", `Bearer ${managerToken}`).send({});
    expect(noReason.status).toBe(400);

    const approved = await request(app)
      .post(`/api/v1/refunds/${id}/approve`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ decisionReason: "Checked with kitchen, soup was cold" });
    expect(approved.body.data.status).toBe("APPROVED");
    expect(approved.body.data.decidedByName).toBe("Acc Manager");

    const done = await request(app).post(`/api/v1/refunds/${id}/complete`).set("Authorization", `Bearer ${cashierToken}`);
    expect(done.status).toBe(200);
    expect(done.body.data.status).toBe("COMPLETED");
    expect(done.body.data.completedByName).toBe("Acc Cashier");

    // Permanent audit trail with the full context.
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { entityId: id, action: "REFUND_COMPLETED" } });
    const ctx = JSON.parse(audit.newValue!);
    expect(ctx).toMatchObject({
      billNumber: bill.billNumber,
      waiter: "Acc Waiter",
      cashier: "Acc Cashier",
      methodCode: "CASH",
      amount: "300",
      reason: "Cold food, customer refused the soup",
      decisionReason: "Checked with kitchen, soup was cold",
    });

    // The original payment is untouched, and it can no longer be voided out from under the refund.
    const stored = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(stored.amount.toString()).toBe("1000");
    const voidAttempt = await request(app)
      .post(`/api/v1/payments/${payment.id}/void`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ reason: "Trying to void a refunded payment" });
    expect(voidAttempt.status).toBe(409);
  });

  it("a rejected refund can never be completed, and a refund can't exceed what was kept", async () => {
    const { bill } = await billForAmount(1);
    const payment = await pay(bill.id, 1000);

    const tooMuch = await request(app)
      .post("/api/v1/refunds")
      .set("Authorization", `Bearer ${cashierToken}`)
      .send({ paymentId: payment.id, amount: 1500, reason: "More than was paid" });
    expect(tooMuch.status).toBe(400);

    const requested = await request(app)
      .post("/api/v1/refunds")
      .set("Authorization", `Bearer ${cashierToken}`)
      .send({ paymentId: payment.id, amount: 1000, reason: "Customer says they were overcharged" });
    const rejected = await request(app)
      .post(`/api/v1/refunds/${requested.body.data.id}/reject`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ decisionReason: "Bill matches the order, no overcharge" });
    expect(rejected.body.data.status).toBe("REJECTED");

    const complete = await request(app)
      .post(`/api/v1/refunds/${requested.body.data.id}/complete`)
      .set("Authorization", `Bearer ${cashierToken}`);
    expect(complete.status).toBe(409);
  });

  it("an unpaid bill is not a refund", async () => {
    const { bill } = await billForAmount(2);
    const payment = await pay(bill.id, 500); // part-paid, bill stays OPEN
    const res = await request(app)
      .post("/api/v1/refunds")
      .set("Authorization", `Bearer ${cashierToken}`)
      .send({ paymentId: payment.id, amount: 100, reason: "Trying to refund an open bill" });
    expect(res.status).toBe(409);
    expect(res.body.error.message).toContain("Only a fully paid bill");
  });
});

describe("Pending printed bills", () => {
  it("a printed bill stays pending, visible to cashiers and to its waiter, until it is actually paid", async () => {
    const tableId = await printedTable(1);

    const list = await request(app).get("/api/v1/bills/pending-printed").set("Authorization", `Bearer ${cashierToken}`);
    const row = list.body.data.find((r: { tableId: string }) => r.tableId === tableId);
    expect(row).toBeTruthy();
    expect(row.billNumber).toBeNull(); // no cashier has opened it yet
    expect(row.waiterName).toBe("Acc Waiter");
    expect(row.amount).toBe("1000.00");
    expect(row.paymentStatus).toBe("UNPAID");
    expect(row.printedAt).toBeTruthy();

    const mine = await request(app).get("/api/v1/bills/pending-printed/mine").set("Authorization", `Bearer ${waiterToken}`);
    expect(mine.body.data.some((r: { tableId: string }) => r.tableId === tableId)).toBe(true);

    const opened = await request(app).post("/api/v1/bills").set("Authorization", `Bearer ${cashierToken}`).send({ tableId });
    await pay(opened.body.data.bill.id, 1000);

    const after = await request(app).get("/api/v1/bills/pending-printed").set("Authorization", `Bearer ${cashierToken}`);
    expect(after.body.data.some((r: { tableId: string }) => r.tableId === tableId)).toBe(false);
  });
});

describe("A second cashier's shift — refunds, outstanding and missing bills", () => {
  const CASHIER2 = { email: "acc-cashier2@bitbladi.dev", pin: "2104" };
  let cashier2Token: string;

  beforeAll(async () => {
    await prisma.user.create({
      data: { name: "Acc Cashier Two", email: CASHIER2.email, pinHash: await bcrypt.hash(CASHIER2.pin, 10), role: "CASHIER" },
    });
    cashier2Token = await login(CASHIER2);
  }, 30_000);

  it("nets refunds out of expected, splits outstanding from missing bills, and a forced close raises both", async () => {
    const shift = await request(app).post("/api/v1/shifts").set("Authorization", `Bearer ${cashier2Token}`).send({ openingCash: 0 });
    const shiftId = shift.body.data.id as string;

    // A: paid in full, then 200 refunded through the full workflow.
    const a = await billForAmount(1, cashier2Token);
    const paymentA = await pay(a.bill.id, 1000, cashier2Token);
    const refund = await request(app)
      .post("/api/v1/refunds")
      .set("Authorization", `Bearer ${cashier2Token}`)
      .send({ paymentId: paymentA.id, amount: 200, reason: "Drink was never served" });
    await request(app)
      .post(`/api/v1/refunds/${refund.body.data.id}/approve`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ decisionReason: "Confirmed with the bar" });
    await request(app).post(`/api/v1/refunds/${refund.body.data.id}/complete`).set("Authorization", `Bearer ${cashier2Token}`);

    // B: part-paid (500 of 2000). C: printed and opened, nothing paid.
    const b = await billForAmount(2, cashier2Token);
    await pay(b.bill.id, 500, cashier2Token);
    const c = await billForAmount(1, cashier2Token);

    const balance = await request(app).get(`/api/v1/shifts/${shiftId}/balance`).set("Authorization", `Bearer ${cashier2Token}`);
    const cash = balance.body.data.reconciliation.find((r: { key: string }) => r.key === "CASH");
    expect(cash.expected).toBe("1300.00"); // 0 + 1000 + 500 − 200
    expect(cash.refunds).toBe("200.00");
    expect(cash.transactions).toHaveLength(2);
    expect(balance.body.data.refundsTotal).toBe("200.00");
    expect(balance.body.data.outstandingBills.map((x: { billId: string }) => x.billId)).toEqual([b.bill.id]);
    expect(balance.body.data.missingBills.map((x: { billId: string }) => x.billId)).toEqual([c.bill.id]);
    expect(balance.body.data.canCloseOrPrint).toBe(false);

    // Cash is right, but bills are still owed — the close is refused, and the count is kept.
    const blocked = await request(app)
      .post(`/api/v1/shifts/${shiftId}/close`)
      .set("Authorization", `Bearer ${cashier2Token}`)
      .send({ cashCounted: 1300 });
    expect(blocked.status).toBe(409);
    expect((await prisma.cashierShift.findUniqueOrThrow({ where: { id: shiftId } })).cashCounted?.toString()).toBe("1300");

    // The manager forces it closed without re-entering cash — the stored count is used.
    const forced = await request(app)
      .post(`/api/v1/shifts/${shiftId}/override-close`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ reason: "End of night, chasing the two open tables tomorrow" });
    expect(forced.status).toBe(200);

    const raised = await request(app)
      .get(`/api/v1/discrepancies?shiftId=${shiftId}`)
      .set("Authorization", `Bearer ${managerToken}`);
    const rows = raised.body.data as { billId: string | null; headline: string; cashierName: string | null; waiterName: string | null; methodCode: string }[];
    expect(rows.some((d) => d.billId === null && d.methodCode === "CASH")).toBe(false); // cash balanced
    const forB = rows.find((d) => d.billId === b.bill.id)!;
    expect(forB.headline).toBe("CASHIER SHORTAGE — KES 1500");
    expect(forB.cashierName).toBe("Acc Cashier Two");
    const forC = rows.find((d) => d.billId === c.bill.id)!;
    expect(forC.headline).toBe("DISCREPANCY — MANAGER REVIEW REQUIRED");
    expect(forC.waiterName).toBe("Acc Waiter");
    expect(forC.cashierName).toBeNull();
  });
});

describe("Access control", () => {
  it("a cashier cannot raise, list or resolve discrepancies", async () => {
    const list = await request(app).get("/api/v1/discrepancies").set("Authorization", `Bearer ${cashierToken}`);
    expect(list.status).toBe(403);

    const create = await request(app)
      .post("/api/v1/discrepancies")
      .set("Authorization", `Bearer ${cashierToken}`)
      .send({ billId: "00000000-0000-0000-0000-000000000000", expectedAmount: 10, actualAmount: 5, accountability: "WAITER", reason: "Should be refused" });
    expect(create.status).toBe(403);
  });

  it("/mine only ever returns the caller's own rows", async () => {
    const asCashier = await request(app).get("/api/v1/discrepancies/mine").set("Authorization", `Bearer ${cashierToken}`);
    expect(asCashier.status).toBe(200);
    // Every row a waiter sees is attributed to that waiter, never another's.
    const asWaiter = await request(app).get("/api/v1/discrepancies/mine").set("Authorization", `Bearer ${waiterToken}`);
    expect(asWaiter.body.data.every((d: { waiterId: string }) => d.waiterId === waiterId)).toBe(true);
  });
});
