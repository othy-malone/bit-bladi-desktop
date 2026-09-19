import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import bcrypt from "bcryptjs";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";

/**
 * A backup is only proven valid by actually restoring it and reading real
 * data back out — not merely by observing that a file got created (§ Phase
 * 19, "TEST RESTORE", 2026-09-07). This test creates a distinctive real
 * row, triggers a real backup through the API, opens the *resulting file*
 * with a completely separate PrismaClient (standing in for "a different
 * process/machine restoring this backup"), and confirms the row reads back
 * correctly from that copy — not from the live database.
 */

const app = createApp();
const MANAGER = { email: "backup-manager@bitbladi.dev", pin: "1701" };

let managerToken: string;
const createdBackupPaths: string[] = [];

async function liveDbDir(): Promise<string> {
  const rows = await prisma.$queryRawUnsafe<{ name: string; file: string }[]>("PRAGMA database_list");
  const main = rows.find((r) => r.name === "main");
  return path.dirname(path.resolve(main!.file));
}

beforeAll(async () => {
  const pinHash = await bcrypt.hash(MANAGER.pin, 10);
  await prisma.user.create({
    data: { name: "Backup Manager", email: MANAGER.email, pinHash, role: "MANAGER" },
  });
  managerToken = (await request(app).post("/api/v1/auth/login").send(MANAGER)).body.data.accessToken;
});

afterAll(async () => {
  for (const p of createdBackupPaths) {
    try {
      fs.unlinkSync(p);
    } catch {
      // already gone — fine
    }
  }
});

describe("Backups", () => {
  it("rejects a waiter creating a backup", async () => {
    const waiterPinHash = await bcrypt.hash("1702", 10);
    await prisma.user.create({
      data: { name: "Backup Waiter", email: "backup-waiter@bitbladi.dev", pinHash: waiterPinHash, role: "WAITER" },
    });
    const waiterToken = (
      await request(app).post("/api/v1/auth/login").send({ email: "backup-waiter@bitbladi.dev", pin: "1702" })
    ).body.data.accessToken;

    const res = await request(app).post("/api/v1/backups").set("Authorization", `Bearer ${waiterToken}`);
    expect(res.status).toBe(403);
  });

  it("creates a backup file next to the live database (not a cwd-relative guess)", async () => {
    const res = await request(app).post("/api/v1/backups").set("Authorization", `Bearer ${managerToken}`);
    expect(res.status).toBe(201);
    expect(res.body.data.fileName).toMatch(/^bitbladi-.*\.db$/);

    const expectedDir = path.join(await liveDbDir(), "backups");
    const fullPath = path.join(expectedDir, res.body.data.fileName);
    createdBackupPaths.push(fullPath);

    expect(fs.existsSync(fullPath)).toBe(true);
  });

  it("lists the backup that was just created", async () => {
    const created = await request(app).post("/api/v1/backups").set("Authorization", `Bearer ${managerToken}`);
    createdBackupPaths.push(path.join(await liveDbDir(), "backups", created.body.data.fileName));

    const res = await request(app).get("/api/v1/backups").set("Authorization", `Bearer ${managerToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data.some((b: { fileName: string }) => b.fileName === created.body.data.fileName)).toBe(true);
  });

  it("RESTORE: a distinctive row written before the backup reads back correctly from the backup file, opened as a totally separate database", async () => {
    const marker = await prisma.restaurantTable.create({
      data: { number: `BACKUP-RESTORE-${Date.now()}`, capacity: 7, notes: "restore-test-marker" },
    });

    const created = await request(app).post("/api/v1/backups").set("Authorization", `Bearer ${managerToken}`);
    expect(created.status).toBe(201);

    const fullPath = path.join(await liveDbDir(), "backups", created.body.data.fileName);
    createdBackupPaths.push(fullPath);
    expect(fs.existsSync(fullPath)).toBe(true);

    // A fresh PrismaClient pointed straight at the backup file — this is
    // the actual "restore": nothing here talks to the live test.db.
    const restored = new PrismaClient({ datasources: { db: { url: `file:${fullPath}` } } });
    try {
      const row = await restored.restaurantTable.findUniqueOrThrow({ where: { id: marker.id } });
      expect(row.number).toBe(marker.number);
      expect(row.capacity).toBe(7);
      expect(row.notes).toBe("restore-test-marker");

      // And the rest of the schema is genuinely usable from the restored
      // copy too, not just the one table we happened to check.
      const userCount = await restored.user.count();
      expect(userCount).toBeGreaterThan(0);
    } finally {
      await restored.$disconnect();
    }
  });

  it("prunes the oldest backups once more than 30 exist", async () => {
    const dir = path.join(await liveDbDir(), "backups");
    fs.mkdirSync(dir, { recursive: true });

    // 30 fake pre-existing backups (real VACUUM INTO 30 times just to test
    // pruning would be needlessly slow) with names that sort oldest-first,
    // exactly matching BACKUP_FILE_PATTERN so createBackup's own pruning
    // logic picks them up the same way it would real ones.
    const fakeNames: string[] = [];
    for (let i = 0; i < 30; i++) {
      const name = `bitbladi-2020-01-01T00-00-${String(i).padStart(2, "0")}-000Z.db`;
      const fullPath = path.join(dir, name);
      fs.writeFileSync(fullPath, "not a real sqlite file — only tests file-count pruning");
      fakeNames.push(name);
      createdBackupPaths.push(fullPath);
    }

    // One real backup on top of the 30 fakes = 31 total, one over the
    // MAX_BACKUPS=30 retention limit — the single oldest file must go.
    const created = await request(app).post("/api/v1/backups").set("Authorization", `Bearer ${managerToken}`);
    expect(created.status).toBe(201);
    createdBackupPaths.push(path.join(dir, created.body.data.fileName));

    const remaining = fs.readdirSync(dir).filter((f) => /^bitbladi-.*\.db$/.test(f));
    expect(remaining).toHaveLength(30);
    expect(remaining).not.toContain(fakeNames[0]); // the oldest one was pruned
    expect(remaining).toContain(created.body.data.fileName); // the newest one survives
  });
});

describe("Automatic, verified backups with an off-PC copy (production hardening C1)", () => {
  const sha = (file: string) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");

  async function setCopyDir(value: string) {
    const res = await request(app)
      .patch("/api/v1/settings")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ backupCopyDir: value });
    expect(res.status).toBe(200);
  }

  async function backupNow() {
    const res = await request(app).post("/api/v1/backups").set("Authorization", `Bearer ${managerToken}`);
    expect(res.status).toBe(201);
    createdBackupPaths.push(path.join(await liveDbDir(), "backups", res.body.data.fileName));
    return res.body.data as { fileName: string; sizeBytes: number };
  }

  beforeAll(async () => {
    // Same row settings.test.ts creates — whichever file runs first, both see the same settings.
    await prisma.restaurantSettings.upsert({
      where: { id: "default" },
      update: {},
      create: {
        id: "default",
        name: "Bit Bladi",
        phone: "+254 700 000000",
        address: "Nairobi, Kenya",
        hours: JSON.stringify({ mon: "10:00-22:00" }),
        socials: JSON.stringify({ instagram: "https://instagram.com/bitbladi" }),
      },
    });
  });

  afterAll(async () => {
    await prisma.restaurantSettings.update({ where: { id: "default" }, data: { backupCopyDir: "" } });
  });

  it("records every backup: checked by SQLite, sized and fingerprinted", async () => {
    const backup = await backupNow();
    const run = await prisma.backupRun.findFirstOrThrow({ where: { fileName: backup.fileName } });
    expect(run).toMatchObject({ status: "SUCCESS", verified: true, trigger: "MANUAL", copyStatus: "NOT_CONFIGURED" });
    expect(run.sizeBytes).toBe(backup.sizeBytes);
    expect(run.sha256).toBe(sha(path.join(await liveDbDir(), "backups", backup.fileName)));
    // No half-written file is ever left looking like a backup — asked of
    // THIS backup specifically. Scanning the whole folder made this depend
    // on every other test file too: a business-day close fires
    // createBackupSafely deliberately unawaited, so a run that ends while
    // one is still vacuuming leaves an orphaned .partial with someone
    // else's timestamp, and this assertion failed for it (2026-09-18).
    expect(fs.existsSync(path.join(await liveDbDir(), "backups", `${backup.fileName}.partial`))).toBe(false);
  });

  it("copies each backup to the configured folder, byte for byte", async () => {
    const dest = fs.mkdtempSync(path.join(os.tmpdir(), "bitbladi-offsite-"));
    try {
      await setCopyDir(dest);
      const backup = await backupNow();
      const run = await prisma.backupRun.findFirstOrThrow({ where: { fileName: backup.fileName } });
      expect(run.copyStatus).toBe("COPIED");
      const copy = path.join(dest, backup.fileName);
      expect(fs.existsSync(copy)).toBe(true);
      expect(sha(copy)).toBe(run.sha256);
    } finally {
      await setCopyDir("");
      fs.rmSync(dest, { recursive: true, force: true });
    }
  });

  it("an unreachable folder is recorded as a failed copy, and the backup on this PC still succeeds", async () => {
    const blocker = path.join(os.tmpdir(), `bitbladi-not-a-folder-${Date.now()}`);
    fs.writeFileSync(blocker, "a file where a folder should be");
    try {
      await setCopyDir(path.join(blocker, "backups"));
      const backup = await backupNow();
      const run = await prisma.backupRun.findFirstOrThrow({ where: { fileName: backup.fileName } });
      expect(run.status).toBe("SUCCESS");
      expect(run.copyStatus).toBe("FAILED");
      expect(run.copyError).toBeTruthy();
    } finally {
      await setCopyDir("");
      fs.rmSync(blocker, { force: true });
    }
  });

  it("refuses a relative folder path", async () => {
    const res = await request(app)
      .patch("/api/v1/settings")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ backupCopyDir: "backups" });
    expect(res.status).toBe(400);
  });

  it("reports the status to managers only", async () => {
    const res = await request(app).get("/api/v1/backups/status").set("Authorization", `Bearer ${managerToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data.lastSuccess).not.toBeNull();
    expect(res.body.data.isOverdue).toBe(false);
    expect(res.body.data.retentionCount).toBe(30);
    expect(res.body.data.scheduleHours).toBe(24);

    const waiterToken = (await request(app).post("/api/v1/auth/login").send({ pin: "1702" })).body.data.accessToken;
    const denied = await request(app).get("/api/v1/backups/status").set("Authorization", `Bearer ${waiterToken}`);
    expect(denied.status).toBe(403);
  });

  it("the scheduler makes a backup once 24 hours have passed since the last good one", async () => {
    const { isBackupDue } = await import("../src/services/backupService.js");
    const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000);
    expect(isBackupDue(null)).toBe(true);
    expect(isBackupDue(hoursAgo(23))).toBe(false);
    expect(isBackupDue(hoursAgo(24.5))).toBe(true);
  });
});
