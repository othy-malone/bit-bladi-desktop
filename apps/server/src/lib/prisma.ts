import { PrismaClient } from "@prisma/client";
import { env, isSqlite } from "./env.js";

/**
 * On SQLite, give Prisma exactly one connection.
 *
 * SQLite allows a single writer at a time, and it does not always make a
 * second writer wait: a transaction that has already read and then needs the
 * write lock while another connection holds it is refused at once
 * (SQLITE_BUSY, surfaced by Prisma as P1008 "Operations timed out after
 * N/A"). With Prisma's default pool of several connections, two staff saving
 * at the same moment (two stock deliveries, say) could lose one of them to a
 * 500. With one connection, Prisma queues every query and transaction in
 * this process instead, so SQLite never sees two writers. Nothing is lost:
 * SQLite could only ever run one write at a time anyway, and a restaurant's
 * load is far below what one connection serves. inventoryAdversarial.test.ts
 * ("movements at once") fails without this.
 *
 * Postgres keeps its normal pool; an explicit connection_limit in
 * DATABASE_URL is respected either way.
 */
function datasourceUrl(): string {
  const url = env.DATABASE_URL;
  if (!isSqlite || /[?&]connection_limit=/.test(url)) {
    return url;
  }
  return `${url}${url.includes("?") ? "&" : "?"}connection_limit=1`;
}

/**
 * Single Prisma client instance for the whole process. Financial
 * operations (payments, business day close) must use
 * `prisma.$transaction(...)` — see services/paymentService.ts (added in
 * the Cashier phase) for the pattern.
 *
 * maxWait is how long a transaction may queue for the connection before it
 * gives up (Prisma's default is 2 s); with a single SQLite connection a
 * short burst of saves queues rather than failing.
 */
export const prisma = new PrismaClient({
  datasources: { db: { url: datasourceUrl() } },
  transactionOptions: { maxWait: 10_000 },
});
