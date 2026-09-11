/**
 * Alternate entry point used only when this server is running embedded
 * inside the packaged Tauri desktop app (spawned as a sidecar process —
 * see apps/pos/src-tauri/src/lib.rs). Unlike the normal `server.ts` entry
 * (LAN deployment, config from a real .env file), this one:
 *
 *   1. Derives DATABASE_URL from APP_DATA_DIR (set by the Rust side to
 *      that machine's per-user app-data folder) so every install gets its
 *      own isolated SQLite file — installing on a second computer can
 *      never collide with or overwrite another install's data.
 *   2. Generates JWT secrets on first launch and persists them next to the
 *      database, instead of requiring a hand-edited .env — nothing here
 *      needs a network connection or a developer setting real secrets.
 *   3. Applies any pending Prisma migrations on every startup (safe/no-op
 *      once up to date) so a fresh install's empty app-data folder gets a
 *      schema without any manual `npm run db:migrate` step.
 *   4. Seeds starter tables/menu the very first time the database has zero
 *      users (see bootstrap/firstRunSeed) — no account and no PIN: the
 *      Owner creates their account on the POS screen (bootstrap/firstOwner).
 *
 * This file must do all of the above — and set every process.env value
 * `lib/env.ts` validates — before anything imports `./app.js` or
 * `./server.js`, since env.ts parses process.env at module-load time.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

const appDataDir = process.env.APP_DATA_DIR;
if (!appDataDir) {
  throw new Error("standalone.ts requires APP_DATA_DIR to be set (the Rust sidecar spawner sets this).");
}
fs.mkdirSync(appDataDir, { recursive: true });

process.env.DATABASE_URL = `file:${path.join(appDataDir, "bitbladi.db")}`;
process.env.NODE_ENV ??= "production";
process.env.PORT ??= "4317";
// Loopback-only: this install's server must never be reachable from
// another computer, even by accident — unlike the LAN deployment path
// (server.ts's default, no HOST set), which needs to bind all interfaces.
process.env.HOST ??= "127.0.0.1";
// WebView2's origin on Windows; `tauri://localhost` covers macOS/Linux
// builds of the same app shell, kept for forward compatibility.
process.env.CORS_ORIGIN ??= "http://tauri.localhost,tauri://localhost";
// Rotating server.log next to the database (see lib/logger.ts).
process.env.LOG_DIR ??= path.join(appDataDir, "logs");

const secretsPath = path.join(appDataDir, "secrets.json");
type Secrets = { jwtAccessSecret: string; jwtRefreshSecret: string };
let secrets: Secrets;
if (fs.existsSync(secretsPath)) {
  secrets = JSON.parse(fs.readFileSync(secretsPath, "utf-8"));
} else {
  secrets = {
    jwtAccessSecret: crypto.randomBytes(48).toString("hex"),
    jwtRefreshSecret: crypto.randomBytes(48).toString("hex"),
  };
  fs.writeFileSync(secretsPath, JSON.stringify(secrets, null, 2), { mode: 0o600 });
}
process.env.JWT_ACCESS_SECRET = secrets.jwtAccessSecret;
process.env.JWT_REFRESH_SECRET = secrets.jwtRefreshSecret;

// This file's own layout in the packaged resource bundle mirrors the repo
// root exactly (see scripts/build-desktop.mjs), so these relative paths
// hold whether run from source (apps/server/dist/standalone.js) or from
// inside the installed app's resources folder.
const repoRoot = path.join(here, "..", "..", "..");
const prismaCli = path.join(repoRoot, "node_modules", "prisma", "build", "index.js");
const schemaPath = path.join(repoRoot, "prisma", "schema.prisma");

console.log("Applying database migrations...");
execFileSync(process.execPath, [prismaCli, "migrate", "deploy", "--schema", schemaPath], {
  cwd: repoRoot,
  env: process.env,
  stdio: "inherit",
});

const { PrismaClient } = await import("@prisma/client");
const prisma = new PrismaClient();
const { runFirstRunSeedIfNeeded } = await import("./bootstrap/firstRunSeed.js");
await runFirstRunSeedIfNeeded(prisma);
// Retire the plain-text Owner PIN file older installs wrote (see legacyPinFile.ts).
const { retireLegacyFirstRunPinFile } = await import("./bootstrap/legacyPinFile.js");
await retireLegacyFirstRunPinFile(prisma, appDataDir);
await prisma.$disconnect();

await import("./server.js");
