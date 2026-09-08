import fs from "node:fs";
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
