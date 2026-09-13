import { afterAll, beforeAll, describe, expect, it } from "vitest";
import bcrypt from "bcryptjs";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { moneyReceivedByMethod } from "../src/services/paymentTotals.js";

const app = createApp();

// Distinct PIN range — see printer.test.ts for why every test PIN in the
// suite must be unique (test.db is shared and never reset between files).
const MANAGER = { email: "recovery-manager@bitbladi.dev", pin: "280101" };
const WAITER = { email: "recovery-waiter@bitbladi.dev", pin: "2802" };
const CASHIER = { email: "recovery-cashier@bitbladi.dev", pin: "2803" };

let managerToken: string;
let waiterToken: string;
let cashierToken: string;
let managerId: string;
let waiterId: string;
let cashierId: string;

let dayOneId: string;
let menuItemId: string;
let tableCounter = 0;

async function login(actor: { email: string; pin: string }) {
  const res = await request(app).post("/api/v1/auth/login").send(actor);
  return res.body.data.accessToken as string;
}

/**
 * A bill from "day one" that the customer walked out on: printed (so the
 * till will accept payment on it later), never paid. Built on real order
 * and bill rows so every figure comes from the same places production
 * reads.
 */
async function unpaidBill(total = 2500) {
  tableCounter += 1;
  const table = await prisma.restaurantTable.create({ data: { number: `REC-${tableCounter}`, capacity: 4 } });
  const session = await prisma.tableSession.create({
    data: {
      tableId: table.id,
      openedById: waiterId,
      // The waiter printed the bill on the night — that is what makes the
      // customer's later payment possible at all.
      billPrintedAt: new Date(),
      billPrintedById: waiterId,
    },
  });
  const order = await prisma.order.create({
    data: {
      orderNumber: 910000 + tableCounter,
      tableSessionId: session.id,
      waiterId,
      businessDayId: dayOneId,
      status: "SERVED",
      subtotal: total,
      total,
      items: { create: [{ menuItemId, nameSnapshot: "Recovery Dish", priceSnapshot: total, quantity: 1 }] },
    },
  });
  const bill = await prisma.bill.create({
    data: {
      billNumber: 710000 + tableCounter,
      tableSessionId: session.id,
      cashierId,
      status: "OPEN",
      total,
      orders: { create: [{ orderId: order.id }] },
    },
  });
  return { billId: bill.id, billNumber: bill.billNumber, orderId: order.id, total };
}

/** Raise, assign, sign and post — the whole commit-1 path, so recovery has something to work against. */
async function postedShortage(assignments: { userId: string; amount: number }[], total = 2500) {
  const bill = await unpaidBill(total);
  const raised = await request(app)
    .post("/api/v1/discrepancies")
    .set("Authorization", `Bearer ${managerToken}`)
    .send({
      billId: bill.billId,
      expectedAmount: total,
      actualAmount: 0,
      accountability: "UNASSIGNED",
      reason: "Customer left without paying",
    });
  expect(raised.status).toBe(201);
  const id = raised.body.data.id as string;

  await request(app)
    .post(`/api/v1/discrepancies/${id}/responsibility`)
    .set("Authorization", `Bearer ${managerToken}`)
    .send({ assignments, reason: "Established at review" });
  for (const a of assignments) {
    await request(app)
      .post(`/api/v1/discrepancies/${id}/acknowledge`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ userId: a.userId });
  }
  const posted = await request(app)
    .post(`/api/v1/discrepancies/${id}/approve`)
    .set("Authorization", `Bearer ${managerToken}`)
    .send({});
  expect(posted.status).toBe(200);
  return { id, ...bill };
}

async function getOne(id: string, token = managerToken) {
  const res = await request(app).get(`/api/v1/discrepancies/${id}`).set("Authorization", `Bearer ${token}`);
  expect(res.status).toBe(200);
  return res.body.data;
}

async function recover(id: string, body: Record<string, unknown>, token = cashierToken) {
  return request(app).post(`/api/v1/discrepancies/${id}/recoveries`).set("Authorization", `Bearer ${token}`).send(body);
}

async function auditFor(id: string, action: string) {
  const row = await prisma.auditLog.findFirst({
    where: { entityType: "PaymentDiscrepancy", entityId: id, action },
    orderBy: { createdAt: "desc" },
  });
  return row ? { ...row, parsed: JSON.parse(row.newValue ?? "{}") } : null;
}

beforeAll(async () => {
  const [mh, wh, ch] = await Promise.all([MANAGER, WAITER, CASHIER].map((p) => bcrypt.hash(p.pin, 10)));
  managerId = (
    await prisma.user.create({ data: { name: "Recovery Manager", email: MANAGER.email, pinHash: mh!, role: "MANAGER" } })
  ).id;
  waiterId = (await prisma.user.create({ data: { name: "Adeng", email: WAITER.email, pinHash: wh!, role: "WAITER" } }))
    .id;
  cashierId = (
    await prisma.user.create({ data: { name: "Sarah", email: CASHIER.email, pinHash: ch!, role: "CASHIER" } })
  ).id;

  const existingDay = await prisma.businessDay.findFirst({ where: { isClosed: false } });
  dayOneId = existingDay?.id ?? (await prisma.businessDay.create({ data: { openedById: managerId } })).id;

  const category = await prisma.category.create({ data: { name: `Recovery Test Menu ${Date.now()}` } });
  menuItemId = (await prisma.menuItem.create({ data: { categoryId: category.id, name: "Recovery Dish", price: 2500 } }))
    .id;
  for (const [code, label] of [["CASH", "Cash"], ["MPESA", "M-Pesa"], ["CARD", "Card"]] as const) {
    await prisma.paymentMethod.upsert({ where: { code }, update: {}, create: { code, label } });
  }
  await prisma.counter.upsert({
    where: { key: "receipt_number" },
    update: {},
    create: { key: "receipt_number", value: 88000 },
  });

  managerToken = await login(MANAGER);
  waiterToken = await login(WAITER);
  cashierToken = await login(CASHIER);
}, 90_000);

afterAll(async () => {
  // See the same note in shortageAccountability.test.ts: an active account
  // left behind slows every login in every later file, because
  // findUserByPin bcrypt-compares against all of them.
  await prisma.user.updateMany({
    where: { email: { in: [MANAGER.email, WAITER.email, CASHIER.email] } },
    data: { isActive: false },
  });
  await prisma.$disconnect();
});

describe("The responsible person pays it back", () => {
  it("in full: accountability clears, and it is never revenue and never a customer payment", async () => {
    const shortage = await postedShortage([{ userId: waiterId, amount: 2500 }]);
    const revenueBefore = (await moneyReceivedByMethod()).total.received;

    const res = await recover(shortage.id, {
      source: "RESPONSIBLE_PERSON",
      amount: 2500,
      methodCode: "CASH",
      paidByUserId: waiterId,
    });

    expect(res.status).toBe(201);
    expect(res.body.data.staffRecovered).toBe("2500");
    expect(res.body.data.customerRecovered).toBe("0");
    expect(res.body.data.accountabilityOutstanding).toBe("0");
    expect(res.body.data.stage).toBe("RECOVERED");
    // Settling is the only thing that resolves a shortage.
    expect(res.body.data.status).toBe("RESOLVED");
    expect(res.body.data.assignments[0].remaining).toBe("0");

    // Not revenue: the day's takings are untouched.
    expect((await moneyReceivedByMethod()).total.received).toBe(revenueBefore);
    // Not a customer payment: the bill is still unpaid, and always will be.
    const bill = await prisma.bill.findUniqueOrThrow({ where: { id: shortage.billId } });
    expect(bill.status).toBe("OPEN");
    expect(await prisma.payment.count({ where: { billId: shortage.billId } })).toBe(0);
    // The customer still owes it — a different number from the accountability one.
    expect(res.body.data.customerOutstanding).toBe("2500");

    const entry = await auditFor(shortage.id, "SHORTAGE_RECOVERY_RECORDED");
    expect(entry!.parsed.source).toBe("RESPONSIBLE_PERSON");
    expect(entry!.parsed.paidBy).toBe("Adeng");
    expect(entry!.parsed.paidByRole).toBe("WAITER");
    expect(entry!.parsed.countsAsRevenue).toBe(false);
    expect(entry!.userId).toBe(cashierId); // received by the cashier
  });

  it("in instalments: PARTIALLY_RECOVERED, then RECOVERED, with the balance right at each step", async () => {
    const shortage = await postedShortage([{ userId: waiterId, amount: 2500 }]);

    const first = await recover(shortage.id, {
      source: "RESPONSIBLE_PERSON",
      amount: 1000,
      methodCode: "CASH",
      paidByUserId: waiterId,
    });
    expect(first.status).toBe(201);
    expect(first.body.data.accountabilityOutstanding).toBe("1500");
    expect(first.body.data.stage).toBe("PARTIALLY_RECOVERED");
    expect(first.body.data.status).toBe("OPEN");
    expect(first.body.data.assignments[0].remaining).toBe("1500");

    const second = await recover(shortage.id, {
      source: "RESPONSIBLE_PERSON",
      amount: 1500,
      methodCode: "CASH",
      paidByUserId: waiterId,
    });
    expect(second.body.data.accountabilityOutstanding).toBe("0");
    expect(second.body.data.stage).toBe("RECOVERED");
    expect(second.body.data.recoveries).toHaveLength(2);
  });

  it("one person's payment never pays down another's share", async () => {
    const shortage = await postedShortage([
      { userId: waiterId, amount: 1500 },
      { userId: cashierId, amount: 1000 },
    ]);

    const res = await recover(shortage.id, {
      source: "RESPONSIBLE_PERSON",
      amount: 500,
      methodCode: "CASH",
      paidByUserId: waiterId,
    });

    expect(res.status).toBe(201);
    const byName = Object.fromEntries(
      res.body.data.assignments.map((a: { userName: string; remaining: string }) => [a.userName, a.remaining])
    );
    expect(byName["Adeng"]).toBe("1000");
    expect(byName["Sarah"]).toBe("1000"); // untouched
    expect(res.body.data.accountabilityOutstanding).toBe("2000");
  });

  it("refuses more than the person owes, more than is outstanding, and an unassigned person", async () => {
    const shortage = await postedShortage([
      { userId: waiterId, amount: 1500 },
      { userId: cashierId, amount: 1000 },
    ]);

    const tooMuchForPerson = await recover(shortage.id, {
      source: "RESPONSIBLE_PERSON",
      amount: 2000,
      methodCode: "CASH",
      paidByUserId: cashierId,
    });
    expect(tooMuchForPerson.status).toBe(400);
    expect(tooMuchForPerson.body.error.message).toContain("only owes");

    const tooMuchOverall = await recover(shortage.id, {
      source: "RESPONSIBLE_PERSON",
      amount: 3000,
      methodCode: "CASH",
      paidByUserId: waiterId,
    });
    expect(tooMuchOverall.status).toBe(400);

    const notResponsible = await recover(shortage.id, {
      source: "RESPONSIBLE_PERSON",
      amount: 100,
      methodCode: "CASH",
      paidByUserId: managerId,
    });
    expect(notResponsible.status).toBe(400);

    expect((await getOne(shortage.id)).accountabilityOutstanding).toBe("2500");
  });

  it("cannot be recovered before it has been posted", async () => {
    const bill = await unpaidBill();
    const raised = await request(app)
      .post("/api/v1/discrepancies")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ billId: bill.billId, accountability: "UNASSIGNED", reason: "Not yet posted" });

    const res = await recover(raised.body.data.id, {
      source: "RESPONSIBLE_PERSON",
      amount: 100,
      methodCode: "CASH",
      paidByUserId: waiterId,
    });
    expect(res.status).toBe(409);
    expect(res.body.error.message).toContain("not been posted");
  });
});

describe("The customer comes back the next day and pays", () => {
  it("settles the bill through the ordinary payment path, on the new date, keeping the original business day", async () => {
    const shortage = await postedShortage([{ userId: waiterId, amount: 2500 }]);
    const revenueBefore = (await moneyReceivedByMethod()).CASH.received;

    const res = await recover(shortage.id, { source: "CUSTOMER", amount: 2500, methodCode: "CASH" });
    expect(res.status).toBe(201);

    // A real payment on the real bill — not a parallel system.
    const payments = await prisma.payment.findMany({
      where: { billId: shortage.billId },
      include: { method: true, receipt: true },
    });
    expect(payments).toHaveLength(1);
    expect(payments[0]!.method.code).toBe("CASH");
    expect(Number(payments[0]!.amount)).toBe(2500);
    // The ordinary path raised a receipt and closed the bill, as it does for any payment.
    expect(payments[0]!.receipt).not.toBeNull();
    const bill = await prisma.bill.findUniqueOrThrow({ where: { id: shortage.billId } });
    expect(bill.status).toBe("PAID");

    // It IS revenue, and it counts on the day the money arrived.
    expect((await moneyReceivedByMethod()).CASH.received).toBe(revenueBefore + 2500);

    // The original business date never moved: the order still belongs to
    // the day it was served, while the payment is dated today.
    const order = await prisma.order.findUniqueOrThrow({ where: { id: shortage.orderId } });
    expect(order.businessDayId).toBe(dayOneId);
    expect(payments[0]!.createdAt.getTime()).toBeGreaterThanOrEqual(order.createdAt.getTime());

    // And the accountability is settled by it.
    expect(res.body.data.customerRecovered).toBe("2500");
    expect(res.body.data.staffRecovered).toBe("0");
    expect(res.body.data.accountabilityOutstanding).toBe("0");
    expect(res.body.data.stage).toBe("RECOVERED");
    expect(res.body.data.customerOutstanding).toBe("0");
    expect(res.body.data.assignments[0].remaining).toBe("0");

    const entry = await auditFor(shortage.id, "SHORTAGE_RECOVERY_RECORDED");
    expect(entry!.parsed.source).toBe("CUSTOMER");
    expect(entry!.parsed.countsAsRevenue).toBe(true);
  });

  it("picks up a payment taken at the till on the normal bill screen, without being told", async () => {
    const shortage = await postedShortage([{ userId: waiterId, amount: 2500 }]);

    // The cashier just settles the bill the usual way — no accountability
    // screen involved at all.
    const paid = await request(app)
      .post("/api/v1/payments")
      .set("Authorization", `Bearer ${cashierToken}`)
      .send({ billId: shortage.billId, methodCode: "CASH", amount: 2500 });
    expect(paid.status).toBe(201);

    const after = await getOne(shortage.id);
    expect(after.customerRecovered).toBe("2500");
    expect(after.accountabilityOutstanding).toBe("0");
    expect(after.stage).toBe("RECOVERED");
    expect(after.recoveries[0].paymentId).toBe(paid.body.data.payment.id);
  });

  it("refuses to collect from the customer again once their bill is paid", async () => {
    const shortage = await postedShortage([{ userId: waiterId, amount: 2500 }]);
    await recover(shortage.id, { source: "CUSTOMER", amount: 2500, methodCode: "CASH" });

    const again = await recover(shortage.id, { source: "CUSTOMER", amount: 2500, methodCode: "CASH" });
    expect(again.status).toBe(409);
    expect(await prisma.payment.count({ where: { billId: shortage.billId } })).toBe(1);
  });

  it("stops the waiter being charged for a bill the customer has already settled", async () => {
    const shortage = await postedShortage([{ userId: waiterId, amount: 2500 }]);
    await recover(shortage.id, { source: "CUSTOMER", amount: 2500, methodCode: "CASH" });

    // The double-collection guard: the loss is already covered.
    const res = await recover(shortage.id, {
      source: "RESPONSIBLE_PERSON",
      amount: 2500,
      methodCode: "CASH",
      paidByUserId: waiterId,
    });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toContain("already been recovered");
    expect((await getOne(shortage.id)).accountabilityOutstanding).toBe("0");
  });

  it("a partial customer payment leaves the rest outstanding, and the two balances stay distinct", async () => {
    const shortage = await postedShortage([{ userId: waiterId, amount: 2500 }]);

    const res = await recover(shortage.id, { source: "CUSTOMER", amount: 1000, methodCode: "CASH" });
    expect(res.status).toBe(201);
    expect(res.body.data.customerRecovered).toBe("1000");
    expect(res.body.data.accountabilityOutstanding).toBe("1500");
    expect(res.body.data.customerOutstanding).toBe("1500");
    expect(res.body.data.stage).toBe("PARTIALLY_RECOVERED");

    // Adeng can now be asked for what is genuinely left, and no more.
    const overpay = await recover(shortage.id, {
      source: "RESPONSIBLE_PERSON",
      amount: 2000,
      methodCode: "CASH",
      paidByUserId: waiterId,
    });
    expect(overpay.status).toBe(400);

    const rest = await recover(shortage.id, {
      source: "RESPONSIBLE_PERSON",
      amount: 1500,
      methodCode: "CASH",
      paidByUserId: waiterId,
    });
    expect(rest.status).toBe(201);
    expect(rest.body.data.accountabilityOutstanding).toBe("0");
    expect(rest.body.data.stage).toBe("RECOVERED");
    // The customer paid 1,000 of a 2,500 bill and still owes 1,500 — the
    // waiter's repayment did not pay the customer's bill.
    expect(rest.body.data.customerOutstanding).toBe("1500");
    const bill = await prisma.bill.findUniqueOrThrow({ where: { id: shortage.billId } });
    expect(bill.status).toBe("OPEN");
  });
});

describe("A customer payment that is later voided", () => {
  it("stops counting as recovered, because the money went back out again", async () => {
    const shortage = await postedShortage([{ userId: waiterId, amount: 2500 }]);
    await recover(shortage.id, { source: "CUSTOMER", amount: 2500, methodCode: "CASH" });
    expect((await getOne(shortage.id)).stage).toBe("RECOVERED");

    const payment = await prisma.payment.findFirstOrThrow({ where: { billId: shortage.billId } });
    const voided = await request(app)
      .post(`/api/v1/payments/${payment.id}/void`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ reason: "Recorded against the wrong bill" });
    expect(voided.status).toBe(200);

    // The customer owes it again...
    const bill = await prisma.bill.findUniqueOrThrow({ where: { id: shortage.billId } });
    expect(bill.status).toBe("OPEN");

    // ...so the restaurant is out of pocket again, and the accountability
    // must say so. Otherwise KES 2,500 of loss silently belongs to nobody:
    // gone from the shortage, back on the customer, chased by no one.
    const after = await getOne(shortage.id);
    expect(after.customerRecovered).toBe("0");
    expect(after.accountabilityOutstanding).toBe("2500");
    expect(after.stage).toBe("POSTED");
    expect(after.status).toBe("OPEN");
    expect(after.assignments[0].remaining).toBe("2500");
  });
});

describe("Writing off what will not be recovered", () => {
  it("clears the remainder with an amount, a reason and a named authoriser", async () => {
    const shortage = await postedShortage([{ userId: waiterId, amount: 2500 }]);
    await recover(shortage.id, {
      source: "RESPONSIBLE_PERSON",
      amount: 1000,
      methodCode: "CASH",
      paidByUserId: waiterId,
    });

    const res = await request(app)
      .post(`/api/v1/discrepancies/${shortage.id}/write-off`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ amount: 1500, reason: "Adeng has left; the rest is not collectable" });

    expect(res.status).toBe(201);
    expect(res.body.data.writtenOff).toBe("1500");
    expect(res.body.data.accountabilityOutstanding).toBe("0");
    // Written off, not recovered — the two outcomes stay distinguishable.
    expect(res.body.data.stage).toBe("WRITTEN_OFF");
    expect(res.body.data.status).toBe("RESOLVED");
    expect(res.body.data.writeOffs[0].authorizedByName).toBe("Recovery Manager");
    expect(res.body.data.writeOffs[0].reason).toContain("not collectable");

    // The shortage itself is untouched — nothing is deleted or edited.
    expect(res.body.data.shortageAmount).toBe("2500");
    expect(res.body.data.staffRecovered).toBe("1000");

    const entry = await auditFor(shortage.id, "SHORTAGE_WRITTEN_OFF");
    expect(entry!.parsed.writtenOffAmount).toBe("1500");
    expect(entry!.parsed.fullyWrittenOff).toBe(true);
    expect(entry!.userId).toBe(managerId);
  });

  it("can be partial, leaving the rest still outstanding", async () => {
    const shortage = await postedShortage([{ userId: waiterId, amount: 2500 }]);

    const res = await request(app)
      .post(`/api/v1/discrepancies/${shortage.id}/write-off`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ amount: 1000, reason: "Partial goodwill" });

    expect(res.status).toBe(201);
    expect(res.body.data.accountabilityOutstanding).toBe("1500");
    expect(res.body.data.stage).toBe("POSTED");
    expect(res.body.data.status).toBe("OPEN");
    // Adeng's share drops by his proportional part of the write-off.
    expect(res.body.data.assignments[0].remaining).toBe("1500");
  });

  it("never exceeds what is outstanding, and is refused once nothing is left", async () => {
    const shortage = await postedShortage([{ userId: waiterId, amount: 2500 }]);
    const url = `/api/v1/discrepancies/${shortage.id}/write-off`;

    const tooMuch = await request(app)
      .post(url)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ amount: 3000, reason: "Too much" });
    expect(tooMuch.status).toBe(400);

    await request(app).post(url).set("Authorization", `Bearer ${managerToken}`).send({ amount: 2500, reason: "All of it" });
    const again = await request(app)
      .post(url)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ amount: 100, reason: "Again" });
    expect(again.status).toBe(409);
    expect((await getOne(shortage.id)).accountabilityOutstanding).toBe("0");
  });

  it("is never automatic — an unassigned remainder just stays outstanding", async () => {
    // 2,500 shortage, only 1,500 assigned. The other 1,000 belongs to
    // nobody and must not quietly disappear.
    const shortage = await postedShortage([{ userId: waiterId, amount: 1500 }]);
    const current = await getOne(shortage.id);
    expect(current.unassignedAmount).toBe("1000");
    expect(current.accountabilityOutstanding).toBe("2500");
    expect(current.writtenOff).toBe("0");
    expect(current.stage).toBe("POSTED");
  });
});

describe("Printing the accountability form", () => {
  it("the cashier can preview and print it, and the print is audited", async () => {
    const shortage = await postedShortage([{ userId: waiterId, amount: 2500 }]);

    const preview = await request(app)
      .get(`/api/v1/documents/accountability/${shortage.id}`)
      .set("Authorization", `Bearer ${cashierToken}`);
    expect(preview.status).toBe(200);
    expect(preview.body.data.kind).toBe("ACCOUNTABILITY");
    const text = JSON.stringify(preview.body.data.rows);
    expect(text).toContain("SHORTAGE / ACCOUNTABILITY FORM");
    expect(text).toContain("Adeng");
    expect(text).toContain("Internal record");
    // A line to sign on, per person, plus the manager's.
    expect(preview.body.data.rows.filter((r: { kind: string }) => r.kind === "signature")).toHaveLength(2);

    const printed = await request(app)
      .post(`/api/v1/discrepancies/${shortage.id}/print`)
      .set("Authorization", `Bearer ${cashierToken}`)
      .send({});
    expect(printed.status).toBe(200);
    // No printer is configured in the test environment, so it reports an
    // honest failure rather than pretending — the same contract as every
    // other print path here.
    expect(printed.body.data).toHaveProperty("printed");
    expect(typeof printed.body.data.printed).toBe("boolean");

    const entry = await auditFor(shortage.id, "SHORTAGE_FORM_PRINTED");
    expect(entry).not.toBeNull();
    expect(entry!.userId).toBe(cashierId);
    expect(entry!.parsed.billNumber).toBe(shortage.billNumber);
  });

  it("can be printed at any stage, and changes nothing about the shortage", async () => {
    const bill = await unpaidBill();
    const raised = await request(app)
      .post("/api/v1/discrepancies")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ billId: bill.billId, accountability: "UNASSIGNED", reason: "Nobody named yet" });
    const id = raised.body.data.id as string;

    const preview = await request(app)
      .get(`/api/v1/documents/accountability/${id}`)
      .set("Authorization", `Bearer ${cashierToken}`);
    expect(preview.status).toBe(200);
    expect(JSON.stringify(preview.body.data.rows)).toContain("NOBODY HAS BEEN MADE RESPONSIBLE YET");

    const before = await prisma.paymentDiscrepancy.findUniqueOrThrow({ where: { id } });
    await request(app).post(`/api/v1/discrepancies/${id}/print`).set("Authorization", `Bearer ${cashierToken}`).send({});
    const after = await prisma.paymentDiscrepancy.findUniqueOrThrow({ where: { id } });
    expect(after.stage).toBe(before.stage);
    expect(after.status).toBe(before.status);
  });

  it("is refused to a waiter, who never prints it", async () => {
    const shortage = await postedShortage([{ userId: waiterId, amount: 2500 }]);
    expect(
      (
        await request(app)
          .get(`/api/v1/documents/accountability/${shortage.id}`)
          .set("Authorization", `Bearer ${waiterToken}`)
      ).status
    ).toBe(403);
    expect(
      (
        await request(app)
          .post(`/api/v1/discrepancies/${shortage.id}/print`)
          .set("Authorization", `Bearer ${waiterToken}`)
          .send({})
      ).status
    ).toBe(403);
  });

  it("prints the original trading date, not the day it is printed", async () => {
    const shortage = await postedShortage([{ userId: waiterId, amount: 2500 }]);
    const preview = await request(app)
      .get(`/api/v1/documents/accountability/${shortage.id}`)
      .set("Authorization", `Bearer ${cashierToken}`);

    const rows = preview.body.data.rows as { kind: string; label?: string; value?: string }[];
    const originalDate = rows.find((r) => r.label === "Original date:")?.value;
    const order = await prisma.order.findUniqueOrThrow({ where: { id: shortage.orderId } });
    const expected = new Intl.DateTimeFormat("en-GB", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
    }).format(order.createdAt);
    expect(originalDate).toBe(expected);
  });
});

describe("The figures the screens actually read", () => {
  // Every other test here reads GET /:id. The manager's dashboard and the
  // staff "my accountability" view are built on the LIST endpoints, which
  // took a lighter database include and so computed their balances from an
  // empty ledger — showing the full amount still outstanding after money
  // had already come back. Asserting through the list is the only way to
  // catch that.
  it("the list endpoints show recoveries, not a stale full balance", async () => {
    const shortage = await postedShortage([{ userId: waiterId, amount: 2500 }]);
    await recover(shortage.id, {
      source: "RESPONSIBLE_PERSON",
      amount: 1000,
      methodCode: "CASH",
      paidByUserId: waiterId,
    });

    const list = await request(app)
      .get("/api/v1/discrepancies?status=OPEN")
      .set("Authorization", `Bearer ${managerToken}`);
    const row = list.body.data.find((d: { id: string }) => d.id === shortage.id);
    expect(row.staffRecovered).toBe("1000");
    expect(row.accountabilityOutstanding).toBe("1500");
    expect(row.stage).toBe("PARTIALLY_RECOVERED");
    expect(row.assignments[0].remaining).toBe("1500");

    // And the waiter's own view agrees with the manager's.
    const mine = await request(app).get("/api/v1/discrepancies/mine").set("Authorization", `Bearer ${waiterToken}`);
    const own = mine.body.data.find((d: { id: string }) => d.id === shortage.id);
    expect(own.accountabilityOutstanding).toBe("1500");
    expect(own.assignments[0].remaining).toBe("1500");
  });

  it("marking a shortage reviewed never erases who it was already raised against", async () => {
    // A shift close raises a cash variance against the cashier who held
    // the drawer. Reviewing it must not reset that to "nobody".
    const bill = await unpaidBill();
    const raised = await request(app)
      .post("/api/v1/discrepancies")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ billId: bill.billId, accountability: "CASHIER", reason: "Short in the drawer" });
    expect(raised.body.data.accountability).toBe("CASHIER");

    const reviewed = await request(app)
      .post(`/api/v1/discrepancies/${raised.body.data.id}/review`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({});
    expect(reviewed.status).toBe(200);
    expect(reviewed.body.data.accountability).toBe("CASHIER");
  });

  it("a manager's own resolution is never reopened by a later payment or a plain read", async () => {
    const shortage = await postedShortage([{ userId: waiterId, amount: 2500 }]);
    const resolved = await request(app)
      .post(`/api/v1/discrepancies/${shortage.id}/resolve`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ resolutionReason: "Settled privately with Adeng" });
    expect(resolved.status).toBe(200);
    expect(resolved.body.data.status).toBe("RESOLVED");

    // The customer then part-pays at the till, and somebody opens the card.
    await request(app)
      .post("/api/v1/payments")
      .set("Authorization", `Bearer ${cashierToken}`)
      .send({ billId: shortage.billId, methodCode: "CASH", amount: 1000 });
    const after = await getOne(shortage.id);

    // Still resolved, still with the manager's reason on it.
    expect(after.status).toBe("RESOLVED");
    expect(after.resolutionReason).toBe("Settled privately with Adeng");
  });

  it("lets the customer settle their whole bill even after staff repaid part of the shortage", async () => {
    const shortage = await postedShortage([{ userId: waiterId, amount: 2500 }]);
    await recover(shortage.id, {
      source: "RESPONSIBLE_PERSON",
      amount: 1000,
      methodCode: "CASH",
      paidByUserId: waiterId,
    });

    // The customer owes 2,500 on their bill. The accountability ledger
    // says 1,500 — a different number about a different thing, and it must
    // not stop the customer paying what they actually owe.
    const res = await recover(shortage.id, { source: "CUSTOMER", amount: 2500, methodCode: "CASH" });
    expect(res.status).toBe(201);

    const bill = await prisma.bill.findUniqueOrThrow({ where: { id: shortage.billId } });
    expect(bill.status).toBe("PAID");
    expect(res.body.data.customerOutstanding).toBe("0");
    // Only the part that covered the remaining loss counts as recovery.
    expect(res.body.data.customerRecovered).toBe("1500");
    expect(res.body.data.accountabilityOutstanding).toBe("0");
  });
});

describe("Permissions and the audit trail", () => {
  it("a waiter can neither record a recovery nor write anything off", async () => {
    const shortage = await postedShortage([{ userId: waiterId, amount: 2500 }]);

    const recovery = await recover(
      shortage.id,
      { source: "RESPONSIBLE_PERSON", amount: 100, methodCode: "CASH", paidByUserId: waiterId },
      waiterToken
    );
    expect(recovery.status).toBe(403);

    const writeOff = await request(app)
      .post(`/api/v1/discrepancies/${shortage.id}/write-off`)
      .set("Authorization", `Bearer ${waiterToken}`)
      .send({ amount: 100, reason: "Not allowed" });
    expect(writeOff.status).toBe(403);
  });

  it("a cashier may take money back but may not write a loss off", async () => {
    const shortage = await postedShortage([{ userId: waiterId, amount: 2500 }]);

    const recovery = await recover(shortage.id, {
      source: "RESPONSIBLE_PERSON",
      amount: 500,
      methodCode: "CASH",
      paidByUserId: waiterId,
    });
    expect(recovery.status).toBe(201);

    const writeOff = await request(app)
      .post(`/api/v1/discrepancies/${shortage.id}/write-off`)
      .set("Authorization", `Bearer ${cashierToken}`)
      .send({ amount: 100, reason: "Cashier's call" });
    expect(writeOff.status).toBe(403);
  });

  it("records every money event with who, what source, how much and which bill", async () => {
    const shortage = await postedShortage([{ userId: waiterId, amount: 2500 }]);
    await recover(shortage.id, {
      source: "RESPONSIBLE_PERSON",
      amount: 1000,
      methodCode: "MPESA",
      paidByUserId: waiterId,
      reference: "QGH7X2LMNP",
    });
    await request(app)
      .post(`/api/v1/discrepancies/${shortage.id}/write-off`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ amount: 1500, reason: "Remainder accepted as a loss" });

    const entries = await prisma.auditLog.findMany({
      where: { entityType: "PaymentDiscrepancy", entityId: shortage.id },
      orderBy: { createdAt: "asc" },
    });
    const actions = entries.map((e) => e.action);
    expect(actions).toContain("SHORTAGE_RECOVERY_RECORDED");
    expect(actions).toContain("SHORTAGE_WRITTEN_OFF");

    const recovery = JSON.parse(entries.find((e) => e.action === "SHORTAGE_RECOVERY_RECORDED")!.newValue!);
    expect(recovery.billNumber).toBe(shortage.billNumber);
    expect(recovery.methodCode).toBe("MPESA");
    expect(recovery.amount).toBe("1000");
    expect(recovery.paidByRole).toBe("WAITER");
    expect(recovery.accountabilityOutstanding).toBe("1500");
    expect(entries.every((e) => e.userId !== null)).toBe(true);
  });
});
