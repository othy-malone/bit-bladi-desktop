import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");
const schemaPath = path.join(repoRoot, "prisma", "schema.prisma");
// Relative to schema.prisma's directory, per Prisma's SQLite path resolution (see docs/ARCHITECTURE.md).
const e2eDbFile = path.join(repoRoot, "prisma", "e2e.db");

/**
 * A dedicated, disposable database so the golden-path test always starts
 * from the exact same seeded state — no leftover manual-testing data, no
 * ordering dependency on other test suites.
 */
export default async function globalSetup() {
  for (const suffix of ["", "-journal"]) {
    const file = e2eDbFile + suffix;
    if (fs.existsSync(file)) fs.unlinkSync(file);
  }

  const env = { ...process.env, DATABASE_URL: "file:./e2e.db" };
  execSync(`npx prisma db push --skip-generate --schema="${schemaPath}" --force-reset`, {
    cwd: repoRoot,
    env,
    stdio: "inherit",
  });
  execSync(`npx tsx prisma/seed.ts`, { cwd: repoRoot, env, stdio: "inherit" });
}
