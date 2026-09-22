import net from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import bcrypt from "bcryptjs";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { buildShiftReportTicketLines } from "../src/printing/PrinterService.js";
import { ticketLinesToPlainText } from "../src/printing/escPosClient.js";

/**
 * The final shift report, once an online order can be settled at the counter
 * (§ online settlement, 2026-09-19).
 *
 * The property this file exists for: every shilling in Total Sales is on a
 * line above it. Online M-Pesa is ordinary M-Pesa and therefore already
 * inside the M-Pesa total, so it needs a line of its own or the four M-Pesa
 * lines come up short with nothing to explain the gap — which on a printed
 * report reads as money gone missing. Paid Online is the mirror image: in
 * Total Sales, on no rail, and labelled as such.
 */

const app = createApp();
let testPrinterServer: net.Server;

const WAITER = { email: "sro-waiter@bitbladi.dev", pin: "3411" };
const CASHIER = { email: "sro-cashier@bitbladi.dev", pin: "3412" };

let waiterToken: string;
let cashierToken: string;
let dishId: string;

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

/** A dine-in bill on a table of its own, printed and open. */
async function tableBill(number: string, quantity: number) {
  const table = await prisma.restaurantTable.create({ data: { number, capacity: 2 } });
  await request(app)
    .post("/api/v1/orders")
    .set(auth(waiterToken))
    .send({ tableId: table.id, items: [{ menuItemId: dishId, quantity }] });
  await request(app).post(`/api/v1/tables/${table.id}/bill/print`).set(auth(waiterToken)).send({});
  const bill = await request(app).post("/api/v1/bills").set(auth(cashierToken)).send({ tableId: table.id });
  return bill.body.data.bill;
}

/** An online bill, printed and open. */
async function onlineBill(quantity: number) {
  const created = await request(app)
    .post("/api/v1/orders")
    .set(auth(waiterToken))
    .send({ orderType: "ONLINE", items: [{ menuItemId: dishId, quantity }] });
  const sessionId = created.body.data.tableSessionId;
  await request(app).post(`/api/v1/online-orders/${sessionId}/bill/print`).set(auth(waiterToken)).send({});
  const bill = await request(app).post("/api/v1/bills").set(auth(cashierToken)).send({ tableSessionId: sessionId });
  return bill.body.data.bill;
}

async function pay(billId: string, amount: number, methodCode: string, channel?: string) {
  const res = await request(app)
    .post("/api/v1/payments")
    .set(auth(cashierToken))
    .send({
      billId,
      amount,
      methodCode,
      channel,
      reference: methodCode === "MPESA" ? `SRO-${Math.random().toString(36).slice(2, 8)}` : undefined,
    });
  expect(res.status).toBe(201);
  return res;
}

beforeAll(async () => {
  await prisma.printer.deleteMany({});
  testPrinterServer = net.createServer((s) => s.on("data", () => {}));
  await new Promise<void>((r) => testPrinterServer.listen(0, "127.0.0.1", () => r()));
  await prisma.printer.create({
    data: {
      name: "SRO Printer",
      type: "ALL",
      connectionType: "NETWORK",
      ip: "127.0.0.1",
      port: (testPrinterServer.address() as net.AddressInfo).port,
      isEnabled: true,
    },
  });

  const owner = await prisma.user.create({
    data: { name: "SRO Owner", email: "sro-owner@bitbladi.dev", pinHash: await bcrypt.hash("3410", 10), role: "OWNER" },
  });
  await prisma.user.create({
    data: { name: "SRO Waiter", email: WAITER.email, pinHash: await bcrypt.hash(WAITER.pin, 10), role: "WAITER" },
  });
  await prisma.user.create({
    data: { name: "SRO Cashier", email: CASHIER.email, pinHash: await bcrypt.hash(CASHIER.pin, 10), role: "CASHIER" },
  });

  const day = await prisma.businessDay.findFirst({ where: { isClosed: false } });
  if (!day) await prisma.businessDay.create({ data: { openedById: owner.id } });
  for (const key of ["order_number", "bill_number", "receipt_number", "shift_number"]) {
    await prisma.counter.upsert({ where: { key }, update: {}, create: { key, value: 90000 } });
  }
  for (const [code, label] of [["CASH", "Cash"], ["MPESA", "M-Pesa"], ["CARD", "Card"], ["ONLINE", "Paid Online"]] as const) {
    await prisma.paymentMethod.upsert({ where: { code }, update: {}, create: { code, label } });
  }

  const category = await prisma.category.create({ data: { name: "SRO Category" } });
  dishId = (await prisma.menuItem.create({ data: { categoryId: category.id, name: "SRO Dish", price: 100 } })).id;

  waiterToken = (await request(app).post("/api/v1/auth/login").send(WAITER)).body.data.accessToken;
  cashierToken = (await request(app).post("/api/v1/auth/login").send(CASHIER)).body.data.accessToken;
});

afterAll(async () => {
  await prisma.printer.deleteMany({});
  if (testPrinterServer) await new Promise<void>((r) => testPrinterServer.close(() => r()));
  await prisma.$disconnect();
});

/**
 * One shift, one of each kind of money:
 *   dine-in cash     500  -> Cash Sales, drawer
 *   online cash      400  -> Cash Sales, drawer (an ordinary CASH payment)
 *   dine-in paybill  300  -> M-Pesa Paybill rail
 *   online M-Pesa    600  -> Online M-Pesa rail (an ordinary MPESA payment)
 *   paid on platform 200  -> Paid Online: no rail, no drawer, still a sale
 *
 * Every figure is a whole number of 100-shilling dishes, because an order
 * line's quantity is validated as an integer.
 */
describe("The final shift report accounts for every shilling in Total Sales", () => {
  const OPENING = 1000;
  let report: Record<string, string>;
  let rows: { key: string; expected: string; actual: string | null; difference: string }[];
  let ticket: string;

  beforeAll(async () => {
    const opened = await request(app).post("/api/v1/shifts").set(auth(cashierToken)).send({ openingCash: OPENING });
    expect(opened.status).toBe(201);
    const shiftId = opened.body.data.id as string;

    await pay((await tableBill("SRO-T01", 5)).id, 500, "CASH");
    await pay((await onlineBill(4)).id, 400, "CASH", "Online Cash");
    await pay((await tableBill("SRO-T02", 3)).id, 300, "MPESA", "M-Pesa Paybill");
    await pay((await onlineBill(6)).id, 600, "MPESA", "Online M-Pesa");
    await pay((await onlineBill(2)).id, 200, "ONLINE");

    const closed = await request(app)
      .post(`/api/v1/shifts/${shiftId}/close`)
      .set(auth(cashierToken))
      .send({
        cashCounted: OPENING + 500 + 400,
        mpesaPaybillCounted: 300,
        // The rail that did not exist before this change. Counting it is
        // what proves the cashier can close at all: without the rail the
        // expected M-Pesa figure was short by 600 and the close raised a
        // false overage against whichever rail the money really arrived on.
        mpesaOnlineCounted: 600,
      });
    expect(closed.status).toBe(200);
    expect(closed.body.data.shift.status).toBe("CLOSED");

    const res = await request(app).get(`/api/v1/shifts/${shiftId}/report`).set(auth(cashierToken));
    expect(res.status).toBe(200);
    report = res.body.data;
    rows = res.body.data.reconciliation;
    ticket = ticketLinesToPlainText(buildShiftReportTicketLines(res.body.data));
  });

  it("gives Online M-Pesa a line of its own, beside the three original rails", () => {
    expect(report.mpesaPaybill).toBe("300.00");
    expect(report.mpesaSendMoney).toBe("0.00");
    expect(report.mpesaPochi).toBe("0.00");
    expect(report.mpesaOnline).toBe("600.00");
  });

  it("counts Online M-Pesa exactly once: in M-Pesa, and once inside Total Sales", () => {
    const mpesaLines =
      Number(report.mpesaPaybill) +
      Number(report.mpesaSendMoney) +
      Number(report.mpesaPochi) +
      Number(report.mpesaOnline);
    expect(mpesaLines).toBeCloseTo(900, 2);

    // Total Sales is exactly the lines above it, each added once.
    expect(Number(report.totalSales)).toBeCloseTo(
      Number(report.cashSales) + mpesaLines + Number(report.cardSales) + Number(report.onlineSales),
      2
    );
    expect(report.totalSales).toBe("2000.00");
  });

  it("puts online cash in the drawer with dine-in cash, and Paid Online nowhere near it", () => {
    // 500 dine-in + 400 online, both ordinary CASH.
    expect(report.cashSales).toBe("900.00");
    expect(report.onlineSales).toBe("200.00");
    const cashRail = rows.find((r) => r.key === "CASH")!;
    // Opening cash plus every cash payment, and not one shilling of the 200.
    expect(Number(cashRail.expected)).toBeCloseTo(OPENING + 900, 2);
  });

  it("reconciles all six rails, with Online M-Pesa counted and balanced", () => {
    expect(rows.map((r) => r.key)).toEqual([
      "CASH",
      "MPESA_PAYBILL",
      "MPESA_SEND_MONEY",
      "MPESA_POCHI",
      "MPESA_ONLINE",
      "CARD",
    ]);
    const online = rows.find((r) => r.key === "MPESA_ONLINE")!;
    expect(Number(online.expected)).toBeCloseTo(600, 2);
    expect(Number(online.actual)).toBeCloseTo(600, 2);
    expect(Number(online.difference)).toBeCloseTo(0, 2);
    expect(report.status).toBe("BALANCED");
  });

  describe("the printed ticket", () => {
    it("carries the Online M-Pesa line, and Paid Online marked as not in the drawer", () => {
      // formatMoney uses minimumFractionDigits: 0, so a whole amount
      // prints without decimals here exactly as it does on every other
      // ticket line -- these are the rendered strings, not rounded ones.
      expect(ticket).toContain("Online M-Pesa:     600");
      expect(ticket).toContain("M-Pesa Paybill:    300");
      // In Total Sales, but never in the drawer, and the ticket says so --
      // the line the PDF and the on-screen report already carried.
      expect(ticket).toMatch(/Paid Online:\s+200\s+\(not in drawer\)/);
      expect(ticket).toContain("Total Sales:       2,000");
      // Expected Cash is opening + cash only: neither Paid Online nor any
      // M-Pesa rail may leak into it.
      expect(ticket).toContain("Expected Cash:     1,900");
    });

    it("stays printable ASCII apart from the one Arabic title line", () => {
      // The printer is sent raw bytes with no code page selected, so a
      // stray en dash or curly quote in a figure line prints as garbage
      // (§ printing encoding). The Arabic second title line is the one
      // deliberate exception, and it predates this file.
      const offenders = ticket
        .split("\n")
        .filter((line) => !/^[؀-ۿ\s]+$/.test(line))
        // Checked by code point rather than a character-class regex: the
        // range has to include the control characters, and a regex saying
        // so trips no-control-regex.
        .filter((line) => [...line].some((ch) => ch.codePointAt(0)! > 127));
      expect(offenders).toEqual([]);
    });
  });
});
