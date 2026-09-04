#!/usr/bin/env node
// Nightly-cron-friendly SQLite backup (§31, §19). Postgres deployments
// should switch to `pg_dump` instead — see README "Switching to Postgres".
//
// This is a plain file copy, not SQLite's atomic `.backup` command, so it
// should only run when the server isn't actively writing (e.g. scheduled
// right after business-day close, not mid-shift) to avoid copying a
// mid-write file.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");
const dbFile = path.join(repoRoot, "prisma", "dev.db");
const backupDir = path.join(repoRoot, "backups");

if (!fs.existsSync(dbFile)) {
  console.error(`No database found at ${dbFile} — nothing to back up.`);
  process.exit(1);
}

fs.mkdirSync(backupDir, { recursive: true });

const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
const destination = path.join(backupDir, `bitbladi-${timestamp}.db`);

fs.copyFileSync(dbFile, destination);
console.log(`Backed up ${dbFile} -> ${destination}`);

// Keep the most recent 30 backups — a restaurant running this nightly gets a month of history for free.
const backups = fs
  .readdirSync(backupDir)
  .filter((f) => f.startsWith("bitbladi-") && f.endsWith(".db"))
  .sort();
const toDelete = backups.slice(0, Math.max(0, backups.length - 30));
for (const file of toDelete) {
  fs.unlinkSync(path.join(backupDir, file));
  console.log(`Pruned old backup: ${file}`);
}
