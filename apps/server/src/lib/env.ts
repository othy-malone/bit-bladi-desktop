import { z } from "zod";

/**
 * Business dates (daily close, sales-by-date, week/month/year buckets) are
 * computed in the server's local time, so pin it to the restaurant's zone
 * regardless of the host clock: a 23:30 Nairobi sale must land on its own
 * date even on a UTC CI runner or a laptop set to another timezone.
 * Override with APP_TIMEZONE (an IANA zone name) for a different site.
 */
process.env.TZ = process.env.APP_TIMEZONE || "Africa/Nairobi";

/**
 * Fail-fast environment validation. Never read process.env directly
 * elsewhere in the codebase — import `env` from here instead (§30: no
 * hardcoded secrets, everything from .env).
 */
const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(4000),
  // Unset by default (Node listens on all interfaces) — LAN deployment
  // needs that so other terminals can reach it. The standalone/embedded
  // build (see standalone.ts) sets this to 127.0.0.1 so the server is
  // never reachable from outside the machine it's running on.
  HOST: z.string().optional(),
  APP_TIMEZONE: z.string().optional(),
  DATABASE_URL: z.string().min(1),
  JWT_ACCESS_SECRET: z.string().min(16, "JWT_ACCESS_SECRET must be at least 16 characters"),
  JWT_REFRESH_SECRET: z.string().min(16, "JWT_REFRESH_SECRET must be at least 16 characters"),
  JWT_ACCESS_TTL: z.string().default("15m"),
  JWT_REFRESH_TTL: z.string().default("30d"),
  CORS_ORIGIN: z.string().default("http://localhost:5173"),
  // Folder for the rotating server log file (lib/logger.ts). The desktop
  // build sets it next to the database; unset = log to the console only.
  LOG_DIR: z.string().optional(),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).optional(),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error("Invalid environment configuration:", parsed.error.flatten().fieldErrors);
  throw new Error("Invalid environment configuration — see above for details.");
}

export const env = parsed.data;

export const corsOrigins = env.CORS_ORIGIN.split(",").map((origin) => origin.trim());

/**
 * SQLite (local dev/test) serializes all writes globally, so a plain
 * `prisma.$transaction` is already race-safe there. Postgres (production
 * target, see prisma/schema.prisma) defaults to Read Committed, which does
 * NOT protect a read-check-then-write sequence from a concurrent
 * transaction — callers that need that protection (payment settlement,
 * shift/business-day open) should pass `{ isolationLevel: "Serializable" }`
 * only when not on SQLite, since Prisma throws if you request an
 * isolation level SQLite doesn't support.
 */
export const isSqlite = env.DATABASE_URL.startsWith("file:");
