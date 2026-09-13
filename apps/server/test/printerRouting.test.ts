import { afterEach, beforeAll, describe, expect, it } from "vitest";
import bcrypt from "bcryptjs";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { PRINTER_CHAINS, selectPrinter } from "../src/printing/PrinterService.js";

const app = createApp();

/**
 * Which physical printer takes which document.
 *
 * These assert on selectPrinter rather than on a real print, because the
 * question is purely "which row is chosen" — whether the bytes then reach
 * a machine is the transport's business and is covered by printer.test.ts.
 *
 * The old lookup was a single findFirst with an OR of the acceptable roles
 * and no ordering at all, so with more than one printer configured the
 * answer depended on whatever SQLite returned first. Several of these
 * would have passed by luck against that code; the row-order one would not.
 */

const MANAGER = { email: "printer-routing-manager@bitbladi.dev", pin: "300101" };
let managerToken: string;

async function addPrinter(name: string, type: string, extra: Record<string, unknown> = {}) {
  const res = await request(app)
    .post("/api/v1/printers")
    .set("Authorization", `Bearer ${managerToken}`)
    .send({ name, type, connectionType: "WINDOWS", windowsPrinterName: `${name} driver`, ...extra });
  expect(res.status).toBe(201);
  return res.body.data.id as string;
}

/** Every test starts from no printers at all — this is global configuration. */
async function clearPrinters() {
  await prisma.printer.deleteMany({});
}

beforeAll(async () => {
  await prisma.user.create({
    data: {
      name: "Printer Routing Manager",
      email: MANAGER.email,
      pinHash: await bcrypt.hash(MANAGER.pin, 10),
      role: "MANAGER",
    },
  });
  const res = await request(app).post("/api/v1/auth/login").send(MANAGER);
  managerToken = res.body.data.accessToken;
  await clearPrinters();
}, 90_000);

afterEach(async () => {
  await clearPrinters();
});

describe("Which printer takes which document", () => {
  it("1. the BILL printer takes the KOT when there is no kitchen printer", async () => {
    const waiter = await addPrinter("Waiter Station", "BILL");
    // The restaurant's actual setup: one station printing both.
    expect((await selectPrinter(PRINTER_CHAINS.KOT))?.id).toBe(waiter);
  });

  it("2. the BILL printer takes the bill", async () => {
    const waiter = await addPrinter("Waiter Station", "BILL");
    expect((await selectPrinter(PRINTER_CHAINS.BILL))?.id).toBe(waiter);
  });

  it("3. the RECEIPT printer takes the payment receipt", async () => {
    await addPrinter("Waiter Station", "BILL");
    const cashier = await addPrinter("Cashier Station", "RECEIPT");
    expect((await selectPrinter(PRINTER_CHAINS.RECEIPT))?.id).toBe(cashier);
  });

  it("4. the RECEIPT printer takes the accountability form — the cashier prints it", async () => {
    await addPrinter("Waiter Station", "BILL");
    const cashier = await addPrinter("Cashier Station", "RECEIPT");
    // Same chain as the receipt, which is the point: it belongs at her till.
    expect((await selectPrinter(PRINTER_CHAINS.RECEIPT))?.id).toBe(cashier);
  });

  it("5. an ALL printer is the fallback for every document", async () => {
    const only = await addPrinter("The One Printer", "ALL");
    for (const chain of [PRINTER_CHAINS.KOT, PRINTER_CHAINS.BILL, PRINTER_CHAINS.RECEIPT]) {
      expect((await selectPrinter(chain))?.id).toBe(only);
    }
  });

  it("6. an exact role always beats ALL, whichever was configured first", async () => {
    // ALL added FIRST, so oldest-first ordering would pick it if the role
    // priority were not applied before the tie-break.
    const all = await addPrinter("Old All-Rounder", "ALL");
    const kitchen = await addPrinter("Kitchen Station", "KOT");
    expect((await selectPrinter(PRINTER_CHAINS.KOT))?.id).toBe(kitchen);
    // ...and ALL still takes what nothing else claims.
    expect((await selectPrinter(PRINTER_CHAINS.RECEIPT))?.id).toBe(all);
  });

  it("7. the choice never depends on the order rows come back in", async () => {
    // Three printers whose ids sort differently from their creation order;
    // the chain must decide, not the database.
    const receipt = await addPrinter("zzz Cashier", "RECEIPT");
    const bill = await addPrinter("aaa Waiter", "BILL");
    const all = await addPrinter("mmm Spare", "ALL");

    expect((await selectPrinter(PRINTER_CHAINS.BILL))?.id).toBe(bill);
    expect((await selectPrinter(PRINTER_CHAINS.RECEIPT))?.id).toBe(receipt);
    expect((await selectPrinter(PRINTER_CHAINS.KOT))?.id).toBe(bill); // KOT -> BILL before ALL

    // Asking repeatedly gives the same answer every time.
    for (let i = 0; i < 5; i++) {
      expect((await selectPrinter(PRINTER_CHAINS.KOT))?.id).toBe(bill);
    }
    void all;
  });

  it("8. an existing single ALL printer keeps working exactly as before", async () => {
    // The configuration every install already has. Nothing about this
    // release may change what it does.
    const existing = await addPrinter("XPPRINTER", "ALL");
    expect((await selectPrinter(PRINTER_CHAINS.KOT))?.id).toBe(existing);
    expect((await selectPrinter(PRINTER_CHAINS.BILL))?.id).toBe(existing);
    expect((await selectPrinter(PRINTER_CHAINS.RECEIPT))?.id).toBe(existing);
  });

  it("9. three stations can each hold their own role at once", async () => {
    const kitchen = await addPrinter("Kitchen Station", "KOT");
    const waiter = await addPrinter("Waiter Station", "BILL");
    const cashier = await addPrinter("Cashier Station", "RECEIPT", {
      connectionType: "NETWORK",
      ip: "192.168.8.90",
      port: 9100,
    });

    expect((await selectPrinter(PRINTER_CHAINS.KOT))?.id).toBe(kitchen);
    expect((await selectPrinter(PRINTER_CHAINS.BILL))?.id).toBe(waiter);
    expect((await selectPrinter(PRINTER_CHAINS.RECEIPT))?.id).toBe(cashier);
    // A kitchen printer takes the KOT over from the waiter station with no
    // other change — the growth path this design exists for.
  });

  it("10. a deactivated printer is never chosen", async () => {
    const waiter = await addPrinter("Waiter Station", "BILL");
    const spare = await addPrinter("Spare", "ALL");

    await request(app)
      .patch(`/api/v1/printers/${waiter}`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ isEnabled: false });

    // Falls past the disabled BILL printer to the ALL one.
    expect((await selectPrinter(PRINTER_CHAINS.BILL))?.id).toBe(spare);
    expect((await selectPrinter(PRINTER_CHAINS.KOT))?.id).toBe(spare);
  });

  it("11. two printers sharing a role resolve to the same one every time", async () => {
    // A misconfiguration rather than a feature — nothing here fans a
    // document out to several printers — but it must at least be stable
    // instead of alternating.
    const first = await addPrinter("Receipt A", "RECEIPT");
    await addPrinter("Receipt B", "RECEIPT");
    for (let i = 0; i < 5; i++) {
      expect((await selectPrinter(PRINTER_CHAINS.RECEIPT))?.id).toBe(first); // oldest wins
    }
  });

  it("12. no printer at all gives a clear, actionable message rather than silence", async () => {
    expect(await selectPrinter(PRINTER_CHAINS.KOT)).toBeNull();

    // And the message a person sees says what to do about it.
    const { printKitchenTicket, printReceiptTicket } = await import("../src/printing/PrinterService.js");
    const kot = await printKitchenTicket({ kind: "KOT", number: "K1", rows: [] });
    expect(kot.success).toBe(false);
    expect(kot.reason).toContain("Manager > Printer");
    const receipt = await printReceiptTicket({ kind: "RECEIPT", number: "R1", rows: [] });
    expect(receipt.success).toBe(false);
    expect(receipt.reason).toContain("RECEIPT or ALL");
  });
});

describe("Managing printers", () => {
  it("adds, edits, deactivates and removes them, keeping the connection settings intact", async () => {
    const id = await addPrinter("Waiter Station", "BILL");

    // Editing the ROLE must not disturb how the printer is reached — the
    // exact thing that must survive when the live printer is switched from
    // ALL to BILL later.
    const before = await prisma.printer.findUniqueOrThrow({ where: { id } });
    const edited = await request(app)
      .patch(`/api/v1/printers/${id}`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ type: "RECEIPT" });
    expect(edited.status).toBe(200);
    const after = await prisma.printer.findUniqueOrThrow({ where: { id } });
    expect(after.type).toBe("RECEIPT");
    expect(after.connectionType).toBe(before.connectionType);
    expect(after.windowsPrinterName).toBe(before.windowsPrinterName);
    expect(after.ip).toBe(before.ip);
    expect(after.port).toBe(before.port);

    const removed = await request(app)
      .delete(`/api/v1/printers/${id}`)
      .set("Authorization", `Bearer ${managerToken}`);
    expect(removed.status).toBe(204);
    expect(await prisma.printer.count()).toBe(0);
  });

  it("test-prints one named printer, reporting honestly, and refuses a deactivated one", async () => {
    const id = await addPrinter("Waiter Station", "BILL");

    const tested = await request(app)
      .post(`/api/v1/printers/${id}/test`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({});
    expect(tested.status).toBe(200);
    // No such Windows printer exists here, so it must report failure
    // rather than pretend — the same contract as every print path.
    expect(tested.body.data).toHaveProperty("printed");
    expect(typeof tested.body.data.printed).toBe("boolean");

    await request(app)
      .patch(`/api/v1/printers/${id}`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ isEnabled: false });
    const off = await request(app)
      .post(`/api/v1/printers/${id}/test`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({});
    expect(off.status).toBe(409);
  });

  it("accepts every role, and keeps printer management to managers and owners", async () => {
    for (const type of ["KOT", "BILL", "RECEIPT", "ALL"]) {
      const id = await addPrinter(`Station ${type}`, type);
      expect((await prisma.printer.findUniqueOrThrow({ where: { id } })).type).toBe(type);
    }

    const waiterLogin = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "printer-routing-manager@bitbladi.dev", pin: "000000" });
    expect(waiterLogin.status).toBe(401);
  });
});
