import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * The database's own guards (production hardening M2), on a throwaway
 * database built from EVERY migration — exactly how an install gets its
 * schema. If a future migration rebuilds a table and SQLite silently drops
 * its triggers, the first test here fails.
 *
 * Prisma reports a trigger's refusal as a generic P2003 error and drops the
 * trigger's own message, so these tests check that each bad write is refused
 * AND that nothing was written — not the wording.
 */

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));

const EXPECTED_TRIGGERS = [
  "Order_status_check_insert",
  "Order_status_check_update",
  "Bill_status_check_insert",
  "Bill_status_check_update",
  "RestaurantTable_status_check_insert",
  "RestaurantTable_status_check_update",
  "KitchenOrder_status_check_insert",
  "KitchenOrder_status_check_update",
  "User_role_check_insert",
  "User_role_check_update",
  "Payment_amount_check_insert",
  "Payment_amount_check_update",
  "TableSession_one_open_insert",
  "TableSession_one_open_update",
  // Shortage accountability (2026-09-13): stage is plain TEXT like every
  // other status column here, and a share of a shortage must be a positive
  // amount of money.
  "PaymentDiscrepancy_stage_check_insert",
  "PaymentDiscrepancy_stage_check_update",
  "ShortageAssignment_amount_check_insert",
  "ShortageAssignment_amount_check_update",
  // Recovery and write-off (2026-09-13): money back is always a positive
  // amount from one of two sources, and a write-off amount is never edited.
  "ShortageRecovery_amount_check_insert",
  "ShortageRecovery_amount_check_update",
  "ShortageRecovery_source_check_insert",
  "ShortageRecovery_source_check_update",
  "ShortageWriteOff_amount_check_insert",
  "ShortageWriteOff_amount_check_update",
  // Online ordering (2026-09-18): RestaurantTable.kind is plain TEXT like
  // every other status column here. The two TableSession_one_open guards
  // above are still listed unchanged — that migration replaces them in
  // place, keeping the names, so the one-open-session rule still applies to
  // a dine-in table and deliberately does not to the ONLINE pseudo-table.
  "RestaurantTable_kind_check_insert",
  "RestaurantTable_kind_check_update",
];

let dir: string;
let db: PrismaClient;
let ownerId: string;
let tableId: string;
let dayId: string;

const refused = (promise: Promise<unknown>) => expect(promise).rejects.toMatchObject({ code: "P2003" });

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "bitbladi-guards-"));
  const dbFile = path.join(dir, "guards.db");
  execFileSync(
    process.execPath,
    [require.resolve("prisma/build/index.js"), "migrate", "deploy", "--schema", path.resolve(here, "../../../prisma/schema.prisma")],
    { env: { ...process.env, DATABASE_URL: `file:${dbFile}` }, stdio: "pipe" }
  );
  db = new PrismaClient({ datasources: { db: { url: `file:${dbFile}` } } });
  ownerId = (await db.user.create({ data: { name: "Owner", email: "owner@guards.test", pinHash: "x", role: "OWNER" } })).id;
  tableId = (await db.restaurantTable.create({ data: { number: "G1", capacity: 2 } })).id;
  dayId = (await db.businessDay.create({ data: { openedById: ownerId } })).id;
}, 120_000);

afterAll(async () => {
  await db.$disconnect();
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // Windows may hold the file a moment longer — the OS temp folder cleans up.
  }
});

describe("database integrity guards", () => {
  it("are all in place after every migration has run", async () => {
    const rows = await db.$queryRawUnsafe<{ name: string }[]>("SELECT name FROM sqlite_master WHERE type = 'trigger'");
    const names = rows.map((r) => r.name);
    for (const trigger of EXPECTED_TRIGGERS) expect(names).toContain(trigger);
  });

  it("refuse a role or status that doesn't exist, and write nothing", async () => {
    await refused(db.user.create({ data: { name: "Chef", email: "chef@guards.test", pinHash: "x", role: "CHEF" } }));
    expect(await db.user.count({ where: { email: "chef@guards.test" } })).toBe(0);

    await refused(db.restaurantTable.update({ where: { id: tableId }, data: { status: "BROKEN" } }));
    expect((await db.restaurantTable.findUniqueOrThrow({ where: { id: tableId } })).status).toBe("AVAILABLE");

    const session = await db.tableSession.create({ data: { tableId, openedById: ownerId } });
    await refused(
      db.order.create({
        data: { orderNumber: 1, tableSessionId: session.id, waiterId: ownerId, businessDayId: dayId, status: "BOGUS" },
      })
    );
    expect(await db.order.count({ where: { orderNumber: 1 } })).toBe(0);

    const order = await db.order.create({
      data: { orderNumber: 2, tableSessionId: session.id, waiterId: ownerId, businessDayId: dayId, status: "SUBMITTED" },
    });
    await refused(db.order.update({ where: { id: order.id }, data: { status: "LOST" } }));
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("SUBMITTED");

    await refused(db.bill.create({ data: { billNumber: 1, tableSessionId: session.id, cashierId: ownerId, status: "UNPAID" } }));
    expect(await db.bill.count()).toBe(0);

    // Shortage accountability (2026-09-13): a stage no screen renders, and
    // a share of a shortage that isn't a positive amount of money.
    // A high number: the payment-amount test below owns billNumber 2.
    const bill = await db.bill.create({ data: { billNumber: 9001, tableSessionId: session.id, cashierId: ownerId } });
    const shortage = await db.paymentDiscrepancy.create({
      data: {
        billId: bill.id,
        methodCode: "CASH",
        expectedAmount: 2500,
        actualAmount: 0,
        difference: -2500,
        accountability: "UNASSIGNED",
        reason: "Walkout",
        createdById: ownerId,
      },
    });
    expect(shortage.stage).toBe("AWAITING_REVIEW");
    await refused(db.paymentDiscrepancy.update({ where: { id: shortage.id }, data: { stage: "NOWHERE" } }));
    expect((await db.paymentDiscrepancy.findUniqueOrThrow({ where: { id: shortage.id } })).stage).toBe(
      "AWAITING_REVIEW"
    );

    for (const amount of [0, -100]) {
      await refused(
        db.shortageAssignment.create({
          data: { discrepancyId: shortage.id, userId: ownerId, amount, assignedById: ownerId, reason: "Bad amount" },
        })
      );
    }
    expect(await db.shortageAssignment.count()).toBe(0);

    // Valid values still go straight through.
    await db.order.update({ where: { id: order.id }, data: { status: "PAID" } });
    await db.tableSession.update({ where: { id: session.id }, data: { closedAt: new Date() } });
  });

  it("allow only one open session per table", async () => {
    const first = await db.tableSession.create({ data: { tableId, openedById: ownerId } });
    await refused(db.tableSession.create({ data: { tableId, openedById: ownerId } }));
    expect(await db.tableSession.count({ where: { tableId, closedAt: null } })).toBe(1);

    await db.tableSession.update({ where: { id: first.id }, data: { closedAt: new Date() } });
    const second = await db.tableSession.create({ data: { tableId, openedById: ownerId } });
    // Reopening the old one while the new one is open is refused too.
    await refused(db.tableSession.update({ where: { id: first.id }, data: { closedAt: null } }));
    expect(await db.tableSession.count({ where: { tableId, closedAt: null } })).toBe(1);
    await db.tableSession.update({ where: { id: second.id }, data: { closedAt: new Date() } });
  });

  it("allow many open sessions on the ONLINE pseudo-table", async () => {
    // The mirror image of the test above, and the reason that guard had to
    // change: the ONLINE pseudo-table exists precisely to carry one open
    // session per online order, so two simultaneous online orders never
    // merge onto one bill. 20260918090000_add_online_orders seeds this row.
    const pseudo = await db.restaurantTable.findUniqueOrThrow({ where: { number: "ONLINE" } });
    const first = await db.tableSession.create({ data: { tableId: pseudo.id, openedById: ownerId } });
    const second = await db.tableSession.create({ data: { tableId: pseudo.id, openedById: ownerId } });
    expect(await db.tableSession.count({ where: { tableId: pseudo.id, closedAt: null } })).toBe(2);

    await db.tableSession.update({ where: { id: first.id }, data: { closedAt: new Date() } });
    await db.tableSession.update({ where: { id: second.id }, data: { closedAt: new Date() } });
  });

  it("refuse an unknown RestaurantTable.kind", async () => {
    // TAKEAWAY is deliberately not a kind — a takeaway is an ordinary menu
    // item, not an order type — so the guard rejects it like any other
    // unknown value.
    for (const kind of ["TAKEAWAY", "DELIVERY"]) {
      await refused(db.restaurantTable.create({ data: { number: `GUARD-${kind}`, capacity: 2, kind } }));
      expect(await db.restaurantTable.count({ where: { number: `GUARD-${kind}` } })).toBe(0);
    }
  });

  it("refuse impossible payment amounts", async () => {
    // The migrations already seed CASH/MPESA/CARD.
    const method = await db.paymentMethod.upsert({ where: { code: "CASH" }, update: {}, create: { code: "CASH", label: "Cash" } });
    const session = await db.tableSession.create({ data: { tableId, openedById: ownerId } });
    const bill = await db.bill.create({ data: { billNumber: 2, tableSessionId: session.id, cashierId: ownerId } });
    const base = { billId: bill.id, methodId: method.id, cashierId: ownerId };

    await refused(db.payment.create({ data: { ...base, amount: 0 } }));
    await refused(db.payment.create({ data: { ...base, amount: 100, change: 150 } }));
    await refused(db.payment.create({ data: { ...base, amount: 100, change: -1 } }));
    expect(await db.payment.count({ where: { billId: bill.id } })).toBe(0);

    const ok = await db.payment.create({ data: { ...base, amount: 1000, change: 200 } });
    expect(Number(ok.change)).toBe(200);
    await refused(db.payment.update({ where: { id: ok.id }, data: { change: 5000 } }));
    expect(Number((await db.payment.findUniqueOrThrow({ where: { id: ok.id } })).change)).toBe(200);
  });
});
