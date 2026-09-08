import { defineConfig } from "@playwright/test";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");

const SERVER_PORT = 4001;
const POS_PORT = 5175;

export default defineConfig({
  testDir: "./tests",
  timeout: 30_000,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: "list",
  use: {
    baseURL: `http://localhost:${POS_PORT}`,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: [
    {
      // DB prep must finish and exit *before* `npm run dev` starts — the
      // server touches the DB (ensureDefaultCategories) at startup. This
      // used to live in a separate `globalSetup` script, but Playwright
      // actually starts webServer processes before running globalSetup
      // (see node_modules/playwright/lib/runner/index.js:
      // createPluginSetupTasks() — which starts webServer — is queued
      // ahead of the globalSetups map), so the server was racing a DB
      // reset that hadn't happened yet and crashing against a stale/absent
      // e2e.db (§26 audit finding, 2026-09-07). Chaining it into this
      // command instead guarantees the ordering Playwright itself doesn't.
      command:
        "npx prisma db push --skip-generate --schema=prisma/schema.prisma --force-reset && " +
        "npx tsx prisma/seed.ts && " +
        "npm run dev -w apps/server",
      cwd: repoRoot,
      env: {
        PORT: String(SERVER_PORT),
        DATABASE_URL: "file:./e2e.db",
        CORS_ORIGIN: `http://localhost:${POS_PORT}`,
      },
      url: `http://localhost:${SERVER_PORT}/api/v1/health`,
      reuseExistingServer: false,
      timeout: 60_000,
      stdout: "pipe",
      stderr: "pipe",
    },
    {
      command: `npm run dev -w apps/pos -- --port ${POS_PORT} --strictPort`,
      cwd: repoRoot,
      env: {
        VITE_API_URL: `http://localhost:${SERVER_PORT}/api/v1`,
      },
      url: `http://localhost:${POS_PORT}`,
      reuseExistingServer: false,
      timeout: 30_000,
      stdout: "pipe",
      stderr: "pipe",
    },
  ],
});
