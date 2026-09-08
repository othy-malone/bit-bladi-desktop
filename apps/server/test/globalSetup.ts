import { execSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..", "..");
const schemaPath = path.join(repoRoot, "prisma", "schema.prisma");

/**
 * Pushes the schema to a dedicated test.db (sibling of dev.db, resolved
 * relative to schema.prisma per Prisma's SQLite path rules — see
 * docs/ARCHITECTURE.md) so integration tests never touch dev data.
 */
export default async function globalSetup() {
  execSync(`npx prisma db push --skip-generate --schema="${schemaPath}" --force-reset`, {
    cwd: repoRoot,
    env: { ...process.env, DATABASE_URL: process.env.DATABASE_URL ?? "file:./test.db" },
    stdio: "inherit",
  });
}
