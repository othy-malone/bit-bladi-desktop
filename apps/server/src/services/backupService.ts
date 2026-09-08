import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/prisma.js";
import { isSqlite } from "../lib/env.js";
import { AppError } from "../lib/AppError.js";
import { logger } from "../lib/logger.js";
import type { BackupInfoDto } from "@bit-bladi/types";

const BACKUP_FILE_PATTERN = /^bitbladi-.*\.db$/;
const MAX_BACKUPS = 30;

/**
 * Backups live next to the live database itself (a "backups" subfolder
 * beside it) rather than a fixed path — this makes it work unmodified for
 * both the standalone desktop build (database in that Windows user's
 * AppData) and a plain LAN/dev checkout (prisma/dev.db), without needing a
 * separate env var just for this.
 *
 * This used to compute the DB's directory from `env.DATABASE_URL` with
 * plain `path.resolve()` (cwd-relative) — but Prisma itself resolves a
 * relative SQLite `file:` URL relative to schema.prisma's directory, not
 * the process's cwd. The two disagree whenever the server runs with a cwd
 * other than the schema directory (exactly the normal case for `npm run
 * dev -w apps/server`, whose cwd is `apps/server`), so backups were
 * silently landing in `apps/server/backups/` instead of next to the real
 * database in `prisma/backups/` (§ Phase 19 gap-rectification, found via an
 * actual backup-restore test, 2026-09-07). Asking SQLite itself via
 * `PRAGMA database_list` for the absolute path of the file it actually has
 * open sidesteps the whole relative-path ambiguity — it's always correct,
 * for both the LAN/dev relative-path case and the desktop build's
 * already-absolute one.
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
    throw AppError.badRequest("Backups are only implemented for the SQLite database (the standalone desktop build and local/LAN dev) — a Postgres deployment should use pg_dump instead.");
  }
}

function readBackupInfo(dir: string, fileName: string): BackupInfoDto {
  const stat = fs.statSync(path.join(dir, fileName));
  return { fileName, createdAt: stat.mtime.toISOString(), sizeBytes: stat.size };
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

/**
 * Uses SQLite's own `VACUUM INTO` rather than a plain file copy — this
 * server is always running while the restaurant is open (there's no natural
 * "quiet, nothing is writing right now" moment the way a nightly-cron LAN
 * deployment might have), so a plain `fs.copyFile` risks capturing a
 * mid-write, corrupt snapshot. `VACUUM INTO` is SQLite's supported way to
 * take a consistent, complete copy of a live database.
 *
 * The destination path is interpolated into raw SQL ($executeRawUnsafe)
 * because SQLite's `VACUUM INTO` doesn't accept its target as a bound
 * parameter — safe here specifically because the path is entirely
 * server-generated from the current timestamp, never from request input.
 */
export async function createBackup(): Promise<BackupInfoDto> {
  assertSqlite();
  const dir = await backupDir();
  fs.mkdirSync(dir, { recursive: true });

  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const fileName = `bitbladi-${timestamp}.db`;
  const destination = path.join(dir, fileName);

  await prisma.$executeRawUnsafe(`VACUUM INTO '${destination.replace(/'/g, "''")}'`);

  const backups = fs.readdirSync(dir).filter((f) => BACKUP_FILE_PATTERN.test(f)).sort();
  const toDelete = backups.slice(0, Math.max(0, backups.length - MAX_BACKUPS));
  for (const file of toDelete) {
    fs.unlinkSync(path.join(dir, file));
  }

  return readBackupInfo(dir, fileName);
}

/** Best-effort — called after a business-day close (see businessDayService); a failed backup must never fail that request. */
export async function createBackupSafely(): Promise<void> {
  try {
    await createBackup();
  } catch (err) {
    logger.error({ err }, "automatic post-close backup failed");
  }
}
