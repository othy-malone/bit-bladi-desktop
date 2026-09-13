import { afterAll, beforeAll, describe, expect, it } from "vitest";
import bcrypt from "bcryptjs";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";

const app = createApp();

// Distinct PIN range — see printer.test.ts for why every test PIN in the
// suite must be unique (test.db is shared and never reset between files).
const OWNER = { email: "shortage-owner@bitbladi.dev", pin: "270101" };
const MANAGER = { email: "shortage-manager@bitbladi.dev", pin: "270102" };
const WAITER = { email: "shortage-waiter@bitbladi.dev", pin: "2703" };
const CASHIER = { email: "shortage-cashier@bitbladi.dev", pin: "2704" };
const OTHER_WAITER = { email: "shortage-waiter2@bitbladi.dev", pin: "2705" };

let ownerToken: string;
let managerToken: string;
let waiterToken: string;
let cashierToken: string;
let otherWaiterToken: string;

let ownerId: string;
let managerId: string;
let waiterId: string;
let cashierId: string;
let deactivatedId: string;

let businessDayId: string;
let menuItemId: string;
let tableCounter = 0;

async function login(actor: { email: string; pin: string }) {
  const res = await request(app).post("/api/v1/auth/login").send(actor);
  return res.body.data.accessToken as string;
}

/**
 * A bill the customer never paid — the situation the whole workflow is
 * about. Built through the real order/bill path so the shortage is raised
 * against genuine rows, never a hand-made fixture.
 */
async function unpaidBill(total = 2500) {
  tableCounter += 1;
  const table = await prisma.restaurantTable.create({
    data: { number: `SHORT-${tableCounter}`, capacity: 4 },
  });
  const session = await prisma.tableSession.create({
    data: { tableId: table.id, openedById: waiterId },
  });
  const order = await prisma.order.create({
    data: {
      orderNumber: 900000 + tableCounter,
      tableSessionId: session.id,
      waiterId,
      businessDayId,
      status: "SERVED",
      subtotal: total,
      total,
      items: { create: [{ menuItemId, nameSnapshot: "Shortage Dish", priceSnapshot: total, quantity: 1 }] },
    },
  });
  const bill = await prisma.bill.create({
    data: {
      billNumber: 700000 + tableCounter,
      tableSessionId: session.id,
      cashierId,
      status: "OPEN",
      total,
      orders: { create: [{ orderId: order.id }] },
    },
  });
  return { billId: bill.id, billNumber: bill.billNumber, total, tableNumber: table.number };
}

/** Raises the shortage the same way a manager would, through the API. */
async function raiseShortage(billId: string, expectedAmount = 2500, actualAmount = 0) {
  const res = await request(app)
    .post("/api/v1/discrepancies")
    .set("Authorization", `Bearer ${managerToken}`)
    .send({
      billId,
      expectedAmount,
      actualAmount,
      accountability: "UNASSIGNED",
      reason: "Customer left without paying",
    });
  expect(res.status).toBe(201);
  return res.body.data;
}

async function getShortage(id: string, token = managerToken) {
  const res = await request(app).get("/api/v1/discrepancies").set("Authorization", `Bearer ${token}`);
  return res.body.data.find((d: { id: string }) => d.id === id);
}

async function auditFor(discrepancyId: string, action: string) {
  return prisma.auditLog.findFirst({
    where: { entityType: "PaymentDiscrepancy", entityId: discrepancyId, action },
    orderBy: { createdAt: "desc" },
  });
}

beforeAll(async () => {
  const people = [OWNER, MANAGER, WAITER, CASHIER, OTHER_WAITER];
  const hashes = await Promise.all(people.map((p) => bcrypt.hash(p.pin, 10)));
  const owner = await prisma.user.create({
    data: { name: "Akon Wol", email: OWNER.email, pinHash: hashes[0]!, role: "OWNER" },
  });
  const manager = await prisma.user.create({
    data: { name: "Shortage Manager", email: MANAGER.email, pinHash: hashes[1]!, role: "MANAGER" },
  });
  const waiter = await prisma.user.create({
    data: { name: "Adeng", email: WAITER.email, pinHash: hashes[2]!, role: "WAITER" },
  });
  const cashier = await prisma.user.create({
    data: { name: "Sarah", email: CASHIER.email, pinHash: hashes[3]!, role: "CASHIER" },
  });
  const otherWaiter = await prisma.user.create({
    data: { name: "Second Waiter", email: OTHER_WAITER.email, pinHash: hashes[4]!, role: "WAITER" },
  });
  const deactivated = await prisma.user.create({
    data: {
      name: "Left The Restaurant",
      email: "shortage-gone@bitbladi.dev",
      pinHash: await bcrypt.hash("270699", 10),
      role: "WAITER",
      isActive: false,
    },
  });
  ownerId = owner.id;
  managerId = manager.id;
  waiterId = waiter.id;
  cashierId = cashier.id;
  deactivatedId = deactivated.id;
  void otherWaiter;

  const existingDay = await prisma.businessDay.findFirst({ where: { isClosed: false } });
  businessDayId = existingDay?.id ?? (await prisma.businessDay.create({ data: { openedById: manager.id } })).id;

  const category = await prisma.category.create({ data: { name: `Shortage Test Menu ${Date.now()}` } });
  menuItemId = (await prisma.menuItem.create({ data: { categoryId: category.id, name: "Shortage Dish", price: 2500 } }))
    .id;
  await prisma.paymentMethod.upsert({ where: { code: "CASH" }, update: {}, create: { code: "CASH", label: "Cash" } });

  ownerToken = await login(OWNER);
  managerToken = await login(MANAGER);
  waiterToken = await login(WAITER);
  cashierToken = await login(CASHIER);
  otherWaiterToken = await login(OTHER_WAITER);
}, 90_000);

afterAll(async () => {
  // Deactivate this file's own accounts before leaving.
  //
  // findUserByPin (pinAuth.ts) has no index to look up by — it is an O(n)
  // bcrypt compare across every ACTIVE user, and test.db is shared and
  // never reset between files. Every account a file leaves active makes
  // every login in every file that runs afterwards slower, which is the
  // documented cause of this suite's timeout flakiness (see the comment
  // in vitest.config.ts). Standing them down costs nothing here and keeps
  // this file from being the straw that breaks a later one.
  await prisma.user.updateMany({
    where: { email: { in: [OWNER.email, MANAGER.email, WAITER.email, CASHIER.email, OTHER_WAITER.email] } },
    data: { isActive: false },
  });
  await prisma.$disconnect();
});

describe("A shortage starts with nobody blamed", () => {
  it("an unpaid bill becomes a shortage awaiting review, with no responsible person", async () => {
    const bill = await unpaidBill();
    const raised = await raiseShortage(bill.billId);

    expect(raised.stage).toBe("AWAITING_REVIEW");
    expect(raised.shortageAmount).toBe("2500");
    expect(raised.assignments).toEqual([]);
    expect(raised.assignedTotal).toBe("0");
    expect(raised.unassignedAmount).toBe("2500");
    expect(raised.fullySigned).toBe(false);
    // The waiter is on the record because he served the table — that is
    // context, not blame. The bucket stays UNASSIGNED.
    expect(raised.waiterName).toBe("Adeng");
    expect(raised.accountability).toBe("UNASSIGNED");
    expect(raised.status).toBe("OPEN");
  });

  it("a manager review moves it on without naming anyone", async () => {
    const bill = await unpaidBill();
    const raised = await raiseShortage(bill.billId);

    const res = await request(app)
      .post(`/api/v1/discrepancies/${raised.id}/review`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({});

    expect(res.status).toBe(200);
    expect(res.body.data.stage).toBe("AWAITING_RESPONSIBILITY");
    expect(res.body.data.reviewedByName).toBe("Shortage Manager");
    expect(res.body.data.assignments).toEqual([]);
    expect(res.body.data.accountability).toBe("UNASSIGNED");

    const second = await request(app)
      .post(`/api/v1/discrepancies/${raised.id}/review`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({});
    expect(second.status).toBe(409);

    expect(await auditFor(raised.id, "SHORTAGE_REVIEWED")).not.toBeNull();
  });
});

describe("Responsibility is a person, not a role", () => {
  it("assigns the waiter, and derives the legacy WAITER bucket the existing screens read", async () => {
    const bill = await unpaidBill();
    const raised = await raiseShortage(bill.billId);

    const res = await request(app)
      .post(`/api/v1/discrepancies/${raised.id}/responsibility`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ assignments: [{ userId: waiterId, amount: 2500 }], reason: "Adeng served and did not collect" });

    expect(res.status).toBe(200);
    expect(res.body.data.stage).toBe("AWAITING_SIGNATURE");
    expect(res.body.data.assignments).toHaveLength(1);
    expect(res.body.data.assignments[0].userName).toBe("Adeng");
    expect(res.body.data.assignments[0].userRole).toBe("WAITER");
    expect(res.body.data.assignments[0].amount).toBe("2500");
    expect(res.body.data.assignedTotal).toBe("2500");
    expect(res.body.data.unassignedAmount).toBe("0");
    // Backward compatibility: the old bucket still says WAITER.
    expect(res.body.data.accountability).toBe("WAITER");
  });

  it("assigns a cashier, a manager and an owner just as readily — the waiter is never assumed", async () => {
    for (const [userId, expectedRole, expectedBucket] of [
      [cashierId, "CASHIER", "CASHIER"],
      [managerId, "MANAGER", "UNASSIGNED"],
      [ownerId, "OWNER", "UNASSIGNED"],
    ] as const) {
      const bill = await unpaidBill();
      const raised = await raiseShortage(bill.billId);
      const res = await request(app)
        .post(`/api/v1/discrepancies/${raised.id}/responsibility`)
        .set("Authorization", `Bearer ${managerToken}`)
        .send({ assignments: [{ userId, amount: 2500 }], reason: "Established during review" });

      expect(res.status).toBe(200);
      expect(res.body.data.assignments[0].userId).toBe(userId);
      expect(res.body.data.assignments[0].userRole).toBe(expectedRole);
      // MANAGER/OWNER have no bucket of their own: the legacy field reads
      // UNASSIGNED rather than pretending they are the waiter, and the
      // assignment carries the real answer.
      expect(res.body.data.accountability).toBe(expectedBucket);
    }
  });

  it("shares one shortage between two people, keeping each person's own amount", async () => {
    const bill = await unpaidBill();
    const raised = await raiseShortage(bill.billId);

    const res = await request(app)
      .post(`/api/v1/discrepancies/${raised.id}/responsibility`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({
        assignments: [
          { userId: waiterId, amount: 1500 },
          { userId: cashierId, amount: 1000 },
        ],
        reason: "Adeng took the order, Sarah let it leave the till unrecorded",
      });

    expect(res.status).toBe(200);
    const byName = Object.fromEntries(
      res.body.data.assignments.map((a: { userName: string; amount: string; userRole: string }) => [
        a.userName,
        { amount: a.amount, role: a.userRole },
      ])
    );
    expect(byName["Adeng"]).toEqual({ amount: "1500", role: "WAITER" });
    expect(byName["Sarah"]).toEqual({ amount: "1000", role: "CASHIER" });
    expect(res.body.data.assignedTotal).toBe("2500");
    expect(res.body.data.unassignedAmount).toBe("0");
    // Largest share decides the single legacy bucket.
    expect(res.body.data.accountability).toBe("WAITER");
  });

  it("refuses to assign more than the shortage itself", async () => {
    const bill = await unpaidBill();
    const raised = await raiseShortage(bill.billId);

    const res = await request(app)
      .post(`/api/v1/discrepancies/${raised.id}/responsibility`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({
        assignments: [
          { userId: waiterId, amount: 2000 },
          { userId: cashierId, amount: 1000 },
        ],
        reason: "Too much",
      });

    expect(res.status).toBe(400);
    expect(res.body.error.message).toContain("never exceed");
    expect((await getShortage(raised.id)).assignments).toEqual([]);
  });

  it("allows a partial assignment and leaves the remainder visibly outstanding", async () => {
    const bill = await unpaidBill();
    const raised = await raiseShortage(bill.billId);

    const res = await request(app)
      .post(`/api/v1/discrepancies/${raised.id}/responsibility`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ assignments: [{ userId: waiterId, amount: 1500 }], reason: "Only part of it is Adeng's" });

    expect(res.status).toBe(200);
    expect(res.body.data.assignedTotal).toBe("1500");
    // The remaining 1,000 is NOT written off and NOT absorbed — it stays
    // outstanding until someone decides what happens to it.
    expect(res.body.data.unassignedAmount).toBe("1000");
  });

  it("rejects the same person twice in one assignment, and an unknown or deactivated person", async () => {
    const bill = await unpaidBill();
    const raised = await raiseShortage(bill.billId);
    const url = `/api/v1/discrepancies/${raised.id}/responsibility`;

    const twice = await request(app)
      .post(url)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({
        assignments: [
          { userId: waiterId, amount: 1000 },
          { userId: waiterId, amount: 500 },
        ],
        reason: "Duplicate person",
      });
    expect(twice.status).toBe(400);

    const unknown = await request(app)
      .post(url)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({
        assignments: [{ userId: "00000000-0000-0000-0000-000000000000", amount: 100 }],
        reason: "Nobody",
      });
    expect(unknown.status).toBe(400);

    const gone = await request(app)
      .post(url)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ assignments: [{ userId: deactivatedId, amount: 100 }], reason: "Someone who left" });
    expect(gone.status).toBe(400);
    expect(gone.body.error.message).toContain("deactivated");
  });

  it("reassigning replaces the whole set and clears signatures, keeping the old set in the audit log", async () => {
    const bill = await unpaidBill();
    const raised = await raiseShortage(bill.billId);
    const url = `/api/v1/discrepancies/${raised.id}/responsibility`;

    await request(app)
      .post(url)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ assignments: [{ userId: waiterId, amount: 2500 }], reason: "First call" });
    await request(app)
      .post(`/api/v1/discrepancies/${raised.id}/acknowledge`)
      .set("Authorization", `Bearer ${waiterToken}`)
      .send({});
    expect((await getShortage(raised.id)).fullySigned).toBe(true);

    const changed = await request(app)
      .post(url)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ assignments: [{ userId: cashierId, amount: 2500 }], reason: "It was actually Sarah" });

    expect(changed.status).toBe(200);
    expect(changed.body.data.assignments).toHaveLength(1);
    expect(changed.body.data.assignments[0].userName).toBe("Sarah");
    // A signature belongs to the amount it was given for — the new set
    // starts unsigned rather than inheriting Adeng's acknowledgement.
    expect(changed.body.data.fullySigned).toBe(false);
    expect(changed.body.data.stage).toBe("AWAITING_SIGNATURE");

    const entry = await auditFor(raised.id, "SHORTAGE_RESPONSIBILITY_CHANGED");
    expect(entry).not.toBeNull();
    expect(JSON.parse(entry!.oldValue!).responsible[0].name).toBe("Adeng");
    expect(JSON.parse(entry!.newValue!).responsible[0].name).toBe("Sarah");
  });
});

describe("Signing the accountability form", () => {
  async function assigned(amounts: { userId: string; amount: number }[]) {
    const bill = await unpaidBill();
    const raised = await raiseShortage(bill.billId);
    await request(app)
      .post(`/api/v1/discrepancies/${raised.id}/responsibility`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ assignments: amounts, reason: "Established during review" });
    return raised.id;
  }

  it("the named person signs their own share, and the audit says they signed it themselves", async () => {
    const id = await assigned([{ userId: waiterId, amount: 2500 }]);

    const res = await request(app)
      .post(`/api/v1/discrepancies/${id}/acknowledge`)
      .set("Authorization", `Bearer ${waiterToken}`)
      .send({});

    expect(res.status).toBe(200);
    expect(res.body.data.assignments[0].acknowledgedAt).not.toBeNull();
    expect(res.body.data.assignments[0].acknowledgedByName).toBe("Adeng");
    expect(res.body.data.fullySigned).toBe(true);
    expect(res.body.data.stage).toBe("AWAITING_APPROVAL");

    const entry = await auditFor(id, "SHORTAGE_ACKNOWLEDGED");
    expect(JSON.parse(entry!.newValue!).recordedBy).toBe("THE PERSON THEMSELVES");
  });

  it("a manager can record that someone's signed paper form came back, and the trail says so", async () => {
    const id = await assigned([{ userId: waiterId, amount: 2500 }]);

    const res = await request(app)
      .post(`/api/v1/discrepancies/${id}/acknowledge`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ userId: waiterId });

    expect(res.status).toBe(200);
    expect(res.body.data.assignments[0].acknowledgedByName).toBe("Shortage Manager");
    const entry = await auditFor(id, "SHORTAGE_ACKNOWLEDGED");
    expect(JSON.parse(entry!.newValue!).recordedBy).toBe("A MANAGER ON THEIR BEHALF");
    expect(JSON.parse(entry!.newValue!).signedFor).toBe("Adeng");
  });

  it("nobody can sign for somebody else, or for a share they were never given", async () => {
    const id = await assigned([{ userId: waiterId, amount: 2500 }]);

    const impersonation = await request(app)
      .post(`/api/v1/discrepancies/${id}/acknowledge`)
      .set("Authorization", `Bearer ${otherWaiterToken}`)
      .send({ userId: waiterId });
    expect(impersonation.status).toBe(403);

    const notMine = await request(app)
      .post(`/api/v1/discrepancies/${id}/acknowledge`)
      .set("Authorization", `Bearer ${otherWaiterToken}`)
      .send({});
    expect(notMine.status).toBe(400);

    expect((await getShortage(id)).fullySigned).toBe(false);
  });

  it("a shared shortage waits for every person, and signing twice is refused", async () => {
    const id = await assigned([
      { userId: waiterId, amount: 1500 },
      { userId: cashierId, amount: 1000 },
    ]);

    await request(app)
      .post(`/api/v1/discrepancies/${id}/acknowledge`)
      .set("Authorization", `Bearer ${waiterToken}`)
      .send({});
    let current = await getShortage(id);
    expect(current.fullySigned).toBe(false);
    expect(current.stage).toBe("AWAITING_SIGNATURE");

    const again = await request(app)
      .post(`/api/v1/discrepancies/${id}/acknowledge`)
      .set("Authorization", `Bearer ${waiterToken}`)
      .send({});
    expect(again.status).toBe(409);

    await request(app)
      .post(`/api/v1/discrepancies/${id}/acknowledge`)
      .set("Authorization", `Bearer ${cashierToken}`)
      .send({});
    current = await getShortage(id);
    expect(current.fullySigned).toBe(true);
    expect(current.stage).toBe("AWAITING_APPROVAL");
  });
});

describe("Manager approval posts the accountability", () => {
  async function readyToPost(amounts: { userId: string; amount: number }[], tokens: string[]) {
    const bill = await unpaidBill();
    const raised = await raiseShortage(bill.billId);
    await request(app)
      .post(`/api/v1/discrepancies/${raised.id}/responsibility`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ assignments: amounts, reason: "Established during review" });
    for (const token of tokens) {
      await request(app)
        .post(`/api/v1/discrepancies/${raised.id}/acknowledge`)
        .set("Authorization", `Bearer ${token}`)
        .send({});
    }
    return raised.id;
  }

  it("posts a fully signed shortage and freezes who owes what", async () => {
    const id = await readyToPost([{ userId: waiterId, amount: 2500 }], [waiterToken]);

    const res = await request(app)
      .post(`/api/v1/discrepancies/${id}/approve`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ reason: "Reviewed with Adeng, he accepts it" });

    expect(res.status).toBe(200);
    expect(res.body.data.stage).toBe("POSTED");
    expect(res.body.data.postedByName).toBe("Shortage Manager");
    expect(res.body.data.postedAt).not.toBeNull();
    // Posting is not resolving: the money is still owed.
    expect(res.body.data.status).toBe("OPEN");

    const reassign = await request(app)
      .post(`/api/v1/discrepancies/${id}/responsibility`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ assignments: [{ userId: cashierId, amount: 2500 }], reason: "Changed my mind" });
    expect(reassign.status).toBe(409);

    const twice = await request(app)
      .post(`/api/v1/discrepancies/${id}/approve`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({});
    expect(twice.status).toBe(409);
  });

  it("refuses to post while anyone still has not signed, naming who", async () => {
    const id = await readyToPost(
      [
        { userId: waiterId, amount: 1500 },
        { userId: cashierId, amount: 1000 },
      ],
      [waiterToken]
    );

    const res = await request(app)
      .post(`/api/v1/discrepancies/${id}/approve`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({});

    expect(res.status).toBe(409);
    expect(res.body.error.message).toContain("Sarah");
    expect((await getShortage(id)).stage).toBe("AWAITING_SIGNATURE");
  });

  it("refuses to post with nobody named", async () => {
    const bill = await unpaidBill();
    const raised = await raiseShortage(bill.billId);

    const res = await request(app)
      .post(`/api/v1/discrepancies/${raised.id}/approve`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({});
    expect(res.status).toBe(400);
  });

  it("posts a partial assignment, recording the remainder that is still nobody's", async () => {
    const id = await readyToPost([{ userId: waiterId, amount: 1500 }], [waiterToken]);

    const res = await request(app)
      .post(`/api/v1/discrepancies/${id}/approve`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ reason: "Only 1,500 could be accounted for" });

    expect(res.status).toBe(200);
    expect(res.body.data.stage).toBe("POSTED");
    expect(res.body.data.unassignedAmount).toBe("1000");
    const entry = await auditFor(id, "SHORTAGE_POSTED");
    expect(JSON.parse(entry!.newValue!).unassignedRemainder).toBe("1000");
  });
});

describe("The whole trail, and who is allowed to do what", () => {
  it("records every step with the person, their role, the amount and the bill", async () => {
    const bill = await unpaidBill();
    const raised = await raiseShortage(bill.billId);
    await request(app)
      .post(`/api/v1/discrepancies/${raised.id}/review`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({});
    await request(app)
      .post(`/api/v1/discrepancies/${raised.id}/responsibility`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ assignments: [{ userId: waiterId, amount: 2500 }], reason: "Adeng accepts it" });
    await request(app)
      .post(`/api/v1/discrepancies/${raised.id}/acknowledge`)
      .set("Authorization", `Bearer ${waiterToken}`)
      .send({});
    await request(app)
      .post(`/api/v1/discrepancies/${raised.id}/approve`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({});

    const actions = await prisma.auditLog.findMany({
      where: { entityType: "PaymentDiscrepancy", entityId: raised.id },
      orderBy: { createdAt: "asc" },
    });
    expect(actions.map((a) => a.action)).toEqual([
      "DISCREPANCY_RAISED",
      "SHORTAGE_REVIEWED",
      "SHORTAGE_RESPONSIBILITY_ASSIGNED",
      "SHORTAGE_ACKNOWLEDGED",
      "SHORTAGE_POSTED",
    ]);
    // Every entry can be read on its own: who, what role, how much, which bill.
    const posted = JSON.parse(actions.at(-1)!.newValue!);
    expect(posted.billNumber).toBe(bill.billNumber);
    expect(posted.responsible).toEqual([
      { name: "Adeng", role: "WAITER", amount: "2500", signed: true },
    ]);
    expect(posted.shortageAmount).toBe("2500");
    expect(actions.every((a) => a.userId !== null)).toBe(true);
  });

  it("a waiter or cashier can never review, assign or approve — only sign their own share", async () => {
    const bill = await unpaidBill();
    const raised = await raiseShortage(bill.billId);

    for (const token of [waiterToken, cashierToken]) {
      expect(
        (await request(app).post(`/api/v1/discrepancies/${raised.id}/review`).set("Authorization", `Bearer ${token}`).send({}))
          .status
      ).toBe(403);
      expect(
        (
          await request(app)
            .post(`/api/v1/discrepancies/${raised.id}/responsibility`)
            .set("Authorization", `Bearer ${token}`)
            .send({ assignments: [{ userId: waiterId, amount: 100 }], reason: "Not allowed" })
        ).status
      ).toBe(403);
      expect(
        (await request(app).post(`/api/v1/discrepancies/${raised.id}/approve`).set("Authorization", `Bearer ${token}`).send({}))
          .status
      ).toBe(403);
    }
  });

  it("an owner can do everything a manager can", async () => {
    const bill = await unpaidBill();
    const raised = await raiseShortage(bill.billId);

    expect(
      (await request(app).post(`/api/v1/discrepancies/${raised.id}/review`).set("Authorization", `Bearer ${ownerToken}`).send({}))
        .status
    ).toBe(200);
    expect(
      (
        await request(app)
          .post(`/api/v1/discrepancies/${raised.id}/responsibility`)
          .set("Authorization", `Bearer ${ownerToken}`)
          .send({ assignments: [{ userId: cashierId, amount: 2500 }], reason: "Owner's call" })
      ).status
    ).toBe(200);
    await request(app)
      .post(`/api/v1/discrepancies/${raised.id}/acknowledge`)
      .set("Authorization", `Bearer ${cashierToken}`)
      .send({});
    expect(
      (await request(app).post(`/api/v1/discrepancies/${raised.id}/approve`).set("Authorization", `Bearer ${ownerToken}`).send({}))
        .status
    ).toBe(200);
  });

  it("a person assigned a share sees it in their own accountability list, whatever their role", async () => {
    const bill = await unpaidBill();
    const raised = await raiseShortage(bill.billId);
    // A manager carrying a share — the case the old waiter/cashier-only
    // view could never show.
    await request(app)
      .post(`/api/v1/discrepancies/${raised.id}/responsibility`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ assignments: [{ userId: managerId, amount: 2500 }], reason: "The manager authorised the walkout" });

    const mine = await request(app).get("/api/v1/discrepancies/mine").set("Authorization", `Bearer ${managerToken}`);
    expect(mine.status).toBe(200);
    const row = mine.body.data.find((d: { id: string }) => d.id === raised.id);
    expect(row).toBeDefined();
    expect(row.assignments[0].userName).toBe("Shortage Manager");
    expect(row.assignments[0].amount).toBe("2500");

    // And it is still nobody else's business.
    const others = await request(app).get("/api/v1/discrepancies/mine").set("Authorization", `Bearer ${otherWaiterToken}`);
    expect(others.body.data.some((d: { id: string }) => d.id === raised.id)).toBe(false);
  });
});

describe("Nothing existing is disturbed", () => {
  it("never edits the bill or its payments, and leaves the legacy status alone until settled", async () => {
    const bill = await unpaidBill();
    const before = await prisma.bill.findUniqueOrThrow({ where: { id: bill.billId } });
    const raised = await raiseShortage(bill.billId);
    await request(app)
      .post(`/api/v1/discrepancies/${raised.id}/responsibility`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ assignments: [{ userId: waiterId, amount: 2500 }], reason: "Adeng" });
    await request(app)
      .post(`/api/v1/discrepancies/${raised.id}/acknowledge`)
      .set("Authorization", `Bearer ${waiterToken}`)
      .send({});
    await request(app)
      .post(`/api/v1/discrepancies/${raised.id}/approve`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({});

    const after = await prisma.bill.findUniqueOrThrow({ where: { id: bill.billId } });
    expect(after.status).toBe(before.status);
    expect(after.total.toString()).toBe(before.total.toString());
    expect(await prisma.payment.count({ where: { billId: bill.billId } })).toBe(0);

    // status stays OPEN through the whole workflow — the shift-close gate
    // and every existing query that reads it keep behaving as before.
    const posted = await prisma.paymentDiscrepancy.findUniqueOrThrow({ where: { id: raised.id } });
    expect(posted.status).toBe("OPEN");
    expect(posted.stage).toBe("POSTED");
  });

  it("refuses to assign anyone to an overage — there is nothing owed", async () => {
    const bill = await unpaidBill(1000);
    // More arrived than was owed: a positive difference, not a shortage.
    const raised = await raiseShortage(bill.billId, 1000, 1500);
    expect(raised.shortageAmount).toBe("0");

    const res = await request(app)
      .post(`/api/v1/discrepancies/${raised.id}/responsibility`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ assignments: [{ userId: waiterId, amount: 100 }], reason: "Nothing to assign" });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toContain("overage");
  });

  it("refuses a share of zero or a negative amount", async () => {
    const bill = await unpaidBill();
    const raised = await raiseShortage(bill.billId);

    for (const amount of [0, -500]) {
      const res = await request(app)
        .post(`/api/v1/discrepancies/${raised.id}/responsibility`)
        .set("Authorization", `Bearer ${managerToken}`)
        .send({ assignments: [{ userId: waiterId, amount }], reason: "Not a real share" });
      expect(res.status).toBe(400);
    }
    expect((await getShortage(raised.id)).assignments).toEqual([]);
    // The database enforces the same rule independently, for any caller
    // that bypasses the API — proved in integrityGuards.test.ts, which is
    // the only suite whose database is built from the migrations (test.db
    // is created with `prisma db push`, which does not run migration SQL
    // and therefore has no triggers).
  });
});
