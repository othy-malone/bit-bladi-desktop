import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import bcrypt from "bcryptjs";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runFirstRunSeedIfNeeded } from "../src/bootstrap/firstRunSeed.js";
import { createFirstOwner } from "../src/bootstrap/firstOwner.js";
import { LEGACY_PIN_FILE_NAME, retireLegacyFirstRunPinFile } from "../src/bootstrap/legacyPinFile.js";

/**
 * A brand-new install, on a throwaway database built from the real
 * migrations: no generated PIN, no PIN file, the Owner chooses their own PIN,
 * and a plain-text PIN file from an older install is retired safely.
 */

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const silent = { info: () => undefined, warn: () => undefined };

let dir: string;
let db: PrismaClient;

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "bitbladi-firstrun-"));
  const dbFile = path.join(dir, "bitbladi.db");
  execFileSync(
    process.execPath,
    [require.resolve("prisma/build/index.js"), "migrate", "deploy", "--schema", path.resolve(here, "../../../prisma/schema.prisma")],
    { env: { ...process.env, DATABASE_URL: `file:${dbFile}` }, stdio: "pipe" }
  );
  db = new PrismaClient({ datasources: { db: { url: `file:${dbFile}` } } });
}, 120_000);

afterAll(async () => {
  await db.$disconnect();
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // Windows may still hold the SQLite file for a moment — the OS temp folder cleans up.
  }
});

describe("first run of a fresh install", () => {
  it("prepares tables and menu, but creates no account and writes no PIN anywhere", async () => {
    await runFirstRunSeedIfNeeded(db);
    expect(await db.user.count()).toBe(0);
    // Eight real dining tables to start with — counted by kind, because the
    // seed also creates the ONLINE pseudo-table (§ Online ordering,
    // 2026-09-18), which is an order-type launcher and not part of the floor
    // plan. Asserting both separately is what keeps this test honest about
    // which is which.
    expect(await db.restaurantTable.count({ where: { kind: "DINE_IN" } })).toBe(8);
    expect(await db.restaurantTable.count({ where: { kind: "ONLINE" } })).toBe(1);
    expect(await db.menuItem.count()).toBeGreaterThan(0);
    // The "Paid Online" method comes with it; the three drawer methods are
    // seeded as they always were.
    expect(await db.paymentMethod.count()).toBe(4);
    expect(fs.readdirSync(dir).filter((f) => /pin/i.test(f))).toEqual([]);
  });

  it("the Owner chooses their own PIN: easy or 4-digit PINs are refused", async () => {
    await expect(createFirstOwner(db, { name: "Owner", pin: "123456" })).rejects.toThrow(/too easy/);
    await expect(createFirstOwner(db, { name: "Owner", pin: "4862" })).rejects.toThrow(/6-digit/);
    expect(await db.user.count()).toBe(0);

    const owner = await createFirstOwner(db, { name: "Akol", pin: "418263" });
    expect(owner.role).toBe("OWNER");
    expect(await bcrypt.compare("418263", owner.pinHash)).toBe(true);
    expect(await db.businessDay.count({ where: { isClosed: false } })).toBe(1);
  });

  it("can only happen once", async () => {
    await expect(createFirstOwner(db, { name: "Second", pin: "527194" })).rejects.toThrow(/already set up/);
    expect(await db.user.count()).toBe(1);
  });
});

describe("the plain-text PIN file older installs wrote", () => {
  const file = () => path.join(dir, LEGACY_PIN_FILE_NAME);

  it("is kept while its Owner has never signed in — deleting it would lock them out", async () => {
    fs.writeFileSync(file(), "Owner login PIN: 418263\n");
    expect(await retireLegacyFirstRunPinFile(db, dir, silent)).toBe("kept");
    expect(fs.existsSync(file())).toBe(true);
  });

  it("is removed once the Owner has signed in, and that Owner must then choose a new PIN", async () => {
    const owner = await db.user.findFirstOrThrow({ where: { role: "OWNER" } });
    await db.auditLog.create({ data: { userId: owner.id, action: "LOGIN", entityType: "User", entityId: owner.id } });
    expect(await retireLegacyFirstRunPinFile(db, dir, silent)).toBe("removed");
    expect(fs.existsSync(file())).toBe(false);
    expect((await db.user.findUniqueOrThrow({ where: { id: owner.id } })).mustChangePin).toBe(true);
  });

  it("is simply removed when its PIN no longer works", async () => {
    fs.writeFileSync(file(), "Owner login PIN: 5093\n");
    expect(await retireLegacyFirstRunPinFile(db, dir, silent)).toBe("removed");
    expect(fs.existsSync(file())).toBe(false);
  });

  it("nothing to do when there is no file", async () => {
    expect(await retireLegacyFirstRunPinFile(db, dir, silent)).toBe("absent");
  });
});
