import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { PrismaClient, type BackupRun } from "@prisma/client";
import type { BackupInfoDto, BackupRunDto, BackupStatusDto, BackupTrigger } from "@bit-bladi/types";
import { prisma } from "../lib/prisma.js";
import { isSqlite } from "../lib/env.js";
import { AppError } from "../lib/AppError.js";
import { logger } from "../lib/logger.js";

/**
 * The one backup implementation (production hardening C1, 2026-09-11).
 *
 *  - Automatic: a scheduler (startBackupScheduler, started by server.ts)
 *    makes one whenever 24 hours have passed since the last good backup —
 *    it no longer depends on anyone closing the business day. Closing the
 *    day still makes one too, and a manager can make one any time.
 *  - Safe while the restaurant is open: SQLite's VACUUM INTO takes a
 *    consistent copy of the live database without stopping it.
 *  - Never trusted blindly: the copy is written to a ".partial" file, opened
 *    as its own database and checked with PRAGMA integrity_check, and only
 *    then renamed into place — a half-written or corrupt file never looks
 *    like a real backup.
 *  - Off this PC: when Settings → Backups names a folder (a USB drive, a
 *    network share, a cloud-synced folder), each backup is also copied there
 *    and the copy is checked byte for byte.
 *  - On the record: every attempt, success or failure, is a BackupRun row,
 *    and the Settings screen shows the status.
 *  - Retention: the newest MAX_BACKUPS are kept in each place; the backup
 *    that was just made is never the one removed.
 */

const BACKUP_FILE_PATTERN = /^bitbladi-.*\.db$/;
export const MAX_BACKUPS = 30;
export const BACKUP_INTERVAL_HOURS = 24;
/** Longer than this without a good backup and every manager screen says so. */
const OVERDUE_AFTER_HOURS = 26;
const SCHEDULER_CHECK_MS = 15 * 60 * 1000;
const SCHEDULER_FIRST_CHECK_MS = 60 * 1000;
/** BackupRun rows kept — a long history, without growing forever. */
const MAX_RUN_ROWS = 500;

/**
 * Backups live next to the live database itself (a "backups" subfolder
 * beside it) rather than a fixed path — this makes it work unmodified for
 * both the standalone desktop build (database in that Windows user's
 * AppData) and a plain LAN/dev checkout (prisma/dev.db). Asking SQLite
 * itself via `PRAGMA database_list` for the absolute path of the file it
 * actually has open sidesteps any relative-path ambiguity (§ Phase 19
 * gap-rectification, 2026-09-07).
 */
async function backupDir(): Promise<string> {
  const rows = await prisma.$queryRawUnsafe<{ name: string; file: string }[]>("PRAGMA database_list");
  const main = rows.find((r) => r.name === "main");
  if (!main?.file) {
    throw AppError.badRequest("Could not determine the live database's file path");
  }
  return path.join(path.dirname(path.resolve(main.file)), "backups");
}

function assertSqlite() {
  if (!isSqlite) {
    throw AppError.badRequest(
      "Backups are only implemented for the SQLite database (the standalone desktop build and local/LAN dev) — a Postgres deployment should use pg_dump instead."
    );
  }
}

function readBackupInfo(dir: string, fileName: string): BackupInfoDto {
  const stat = fs.statSync(path.join(dir, fileName));
  return { fileName, createdAt: stat.mtime.toISOString(), sizeBytes: stat.size };
}

function sha256File(file: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

/** A short, safe description of a failure for the status screen and log — never a stack trace. */
function describeError(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").slice(0, 300);
}

function toRunDto(run: BackupRun): BackupRunDto {
  return {
    id: run.id,
    trigger: run.trigger as BackupTrigger,
    status: run.status as BackupRunDto["status"],
    startedAt: run.startedAt.toISOString(),
    finishedAt: run.finishedAt?.toISOString() ?? null,
    fileName: run.fileName,
    sizeBytes: run.sizeBytes,
    verified: run.verified,
    error: run.error,
    copyStatus: run.copyStatus as BackupRunDto["copyStatus"],
    copyPath: run.copyPath,
    copyError: run.copyError,
  };
}

export async function listBackups(): Promise<BackupInfoDto[]> {
  assertSqlite();
  const dir = await backupDir();
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => BACKUP_FILE_PATTERN.test(f))
    .map((fileName) => readBackupInfo(dir, fileName))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Opens the finished backup as its own database and has SQLite check every page of it. */
async function verifyBackupFile(file: string): Promise<void> {
  const db = new PrismaClient({ datasources: { db: { url: `file:${file}` } } });
  try {
    const rows = await db.$queryRawUnsafe<Record<string, unknown>[]>("PRAGMA integrity_check");
    const result = rows.map((row) => String(Object.values(row)[0])).join("; ");
    if (result !== "ok") {
      throw new Error(`integrity check failed: ${result.slice(0, 200)}`);
    }
    // A readable file that isn't actually the POS database (empty, or some
    // other SQLite file) must not count as a backup either.
    const core = await db.$queryRawUnsafe<{ c: number | bigint }[]>(
      `SELECT COUNT(*) AS c FROM sqlite_master WHERE type = 'table' AND name IN ('User', 'Order', 'Payment', 'Receipt')`
    );
    if (Number(core[0]?.c ?? 0) !== 4) {
      throw new Error("the backup file does not contain the POS tables");
    }
  } finally {
    await db.$disconnect();
  }
}

/** Keeps the newest MAX_BACKUPS; never removes `keep` (the backup just made). */
function pruneOldBackups(dir: string, keep: string) {
  const files = fs
    .readdirSync(dir)
    .filter((f) => BACKUP_FILE_PATTERN.test(f))
    .sort();
  const excess = files.length - MAX_BACKUPS;
  if (excess <= 0) return;
  for (const file of files.slice(0, excess)) {
    if (file === keep) continue;
    fs.unlinkSync(path.join(dir, file));
  }
}

/** Copies a finished backup to the off-PC folder, checks it byte for byte, then applies retention there too. */
function copyToDestination(source: string, fileName: string, destinationDir: string): string {
  fs.mkdirSync(destinationDir, { recursive: true });
  const target = path.join(destinationDir, fileName);
  const partial = `${target}.partial`;
  fs.copyFileSync(source, partial);
  if (sha256File(partial) !== sha256File(source)) {
    fs.rmSync(partial, { force: true });
    throw new Error("the copy did not match the original backup");
  }
  fs.renameSync(partial, target);
  pruneOldBackups(destinationDir, fileName);
  return target;
}

async function runBackup(trigger: BackupTrigger): Promise<BackupInfoDto> {
  const startedAt = new Date();
  // Written first and marked FAILED until it finishes: a backup cut off
  // halfway (power loss, app killed) is on record as not having completed.
  const run = await prisma.backupRun.create({
    data: { trigger, status: "FAILED", startedAt, error: "The backup did not finish." },
  });

  let partialPath: string | null = null;
  try {
    const dir = await backupDir();
    fs.mkdirSync(dir, { recursive: true });

    const fileName = `bitbladi-${startedAt.toISOString().replace(/[:.]/g, "-")}.db`;
    const finalPath = path.join(dir, fileName);
    partialPath = `${finalPath}.partial`;
    fs.rmSync(partialPath, { force: true });

    // The destination is interpolated into raw SQL because SQLite's VACUUM
    // INTO doesn't accept a bound parameter — safe because the path is
    // entirely server-generated (a timestamp), never request input.
    await prisma.$executeRawUnsafe(`VACUUM INTO '${partialPath.replace(/'/g, "''")}'`);
    await verifyBackupFile(partialPath);
    fs.renameSync(partialPath, finalPath);
    partialPath = null;

    const sizeBytes = fs.statSync(finalPath).size;
    const sha256 = sha256File(finalPath);
    pruneOldBackups(dir, fileName);

    const settings = await prisma.restaurantSettings.findUnique({ where: { id: "default" } });
    const copyDir = settings?.backupCopyDir.trim() ?? "";
    let copyStatus: BackupRunDto["copyStatus"] = "NOT_CONFIGURED";
    let copyPath: string | null = null;
    let copyError: string | null = null;
    if (copyDir) {
      try {
        copyPath = copyToDestination(finalPath, fileName, copyDir);
        copyStatus = "COPIED";
      } catch (err) {
        copyStatus = "FAILED";
        copyError = describeError(err);
        logger.error({ copyDir, error: copyError }, "backup could not be copied to the configured folder");
      }
    }

    await prisma.backupRun.update({
      where: { id: run.id },
      data: {
        status: "SUCCESS",
        finishedAt: new Date(),
        fileName,
        sizeBytes,
        sha256,
        verified: true,
        error: null,
        copyStatus,
        copyPath,
        copyError,
      },
    });
    logger.info({ trigger, fileName, sizeBytes, copyStatus }, "backup completed and verified");
    await trimRunHistory();
    return readBackupInfo(dir, fileName);
  } catch (err) {
    if (partialPath) fs.rmSync(partialPath, { force: true });
    const message = describeError(err);
    await prisma.backupRun
      .update({ where: { id: run.id }, data: { status: "FAILED", finishedAt: new Date(), error: message } })
      .catch(() => undefined);
    logger.error({ trigger, error: message }, "backup failed");
    throw err instanceof AppError
      ? err
      : new AppError(500, "BACKUP_FAILED", "The backup could not be completed. See Settings → Backups for the reason.");
  }
}

async function trimRunHistory() {
  const old = await prisma.backupRun.findMany({ orderBy: { startedAt: "desc" }, skip: MAX_RUN_ROWS, select: { id: true } });
  if (old.length) {
    await prisma.backupRun.deleteMany({ where: { id: { in: old.map((r) => r.id) } } });
  }
}

let running: Promise<BackupInfoDto> | null = null;

export async function createBackup(trigger: BackupTrigger = "MANUAL"): Promise<BackupInfoDto> {
  assertSqlite();
  if (running) {
    throw AppError.conflict("A backup is already running. Wait a moment, then check the list.");
  }
  running = runBackup(trigger);
  try {
    return await running;
  } finally {
    running = null;
  }
}

/** Best-effort — the scheduler and the business-day close must never fail because a backup did. It is still recorded. */
export async function createBackupSafely(trigger: BackupTrigger): Promise<void> {
  try {
    await createBackup(trigger);
  } catch (err) {
    logger.error({ trigger, error: describeError(err) }, "automatic backup failed");
  }
}

/** True once BACKUP_INTERVAL_HOURS have passed since the last good backup (or there never was one). */
export function isBackupDue(lastSuccessAt: Date | null, now: Date = new Date()): boolean {
  return !lastSuccessAt || now.getTime() - lastSuccessAt.getTime() >= BACKUP_INTERVAL_HOURS * 3_600_000;
}

async function lastSuccessfulBackupAt(): Promise<Date | null> {
  const run = await prisma.backupRun.findFirst({ where: { status: "SUCCESS" }, orderBy: { startedAt: "desc" } });
  if (run) return run.finishedAt ?? run.startedAt;
  // Backups made before BackupRun existed still count.
  const newest = (await listBackups())[0];
  return newest ? new Date(newest.createdAt) : null;
}

/** Starts the automatic daily backup. Returns a stop function. SQLite only (Postgres uses pg_dump). */
export function startBackupScheduler(): () => void {
  if (!isSqlite) return () => undefined;
  const check = async () => {
    try {
      if (isBackupDue(await lastSuccessfulBackupAt())) {
        await createBackupSafely("SCHEDULED");
      }
    } catch (err) {
      logger.error({ error: describeError(err) }, "backup scheduler check failed");
    }
  };
  const first = setTimeout(check, SCHEDULER_FIRST_CHECK_MS);
  const timer = setInterval(check, SCHEDULER_CHECK_MS);
  first.unref();
  timer.unref();
  logger.info({ everyHours: BACKUP_INTERVAL_HOURS }, "automatic backups scheduled");
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}

export async function getBackupStatus(): Promise<BackupStatusDto> {
  assertSqlite();
  const [lastSuccess, lastFailure, recentRuns, settings, lastSuccessAt] = await Promise.all([
    prisma.backupRun.findFirst({ where: { status: "SUCCESS" }, orderBy: { startedAt: "desc" } }),
    prisma.backupRun.findFirst({ where: { status: "FAILED" }, orderBy: { startedAt: "desc" } }),
    prisma.backupRun.findMany({ orderBy: { startedAt: "desc" }, take: 10 }),
    prisma.restaurantSettings.findUnique({ where: { id: "default" } }),
    lastSuccessfulBackupAt(),
  ]);
  return {
    lastSuccess: lastSuccess ? toRunDto(lastSuccess) : null,
    lastFailure: lastFailure ? toRunDto(lastFailure) : null,
    recentRuns: recentRuns.map(toRunDto),
    isOverdue: !lastSuccessAt || Date.now() - lastSuccessAt.getTime() > OVERDUE_AFTER_HOURS * 3_600_000,
    scheduleHours: BACKUP_INTERVAL_HOURS,
    retentionCount: MAX_BACKUPS,
    localDir: await backupDir(),
    copyDir: settings?.backupCopyDir ?? "",
  };
}
