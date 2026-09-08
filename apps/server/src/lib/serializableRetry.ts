import { Prisma } from "@prisma/client";

const MAX_ATTEMPTS = 3;

/**
 * Postgres SERIALIZABLE transactions are documented to fail with a
 * serialization error when two transactions genuinely conflict — that's
 * not a bug, it's how SERIALIZABLE is designed to work: the "losing"
 * transaction must be retried from scratch by the application, at which
 * point it re-reads the winner's now-committed state and produces the
 * correct outcome (join the session that now exists, see the bill that's
 * now PAID, etc.) instead of surfacing a raw error. Every place in this
 * codebase using `{ isolationLevel: "Serializable" }` needs this wrapper.
 *
 * SQLite has no equivalent failure mode — its single-writer model
 * serializes concurrent transactions without ever raising a conflict — so
 * this path is completely invisible in local/SQLite dev and can only be
 * exercised against real Postgres. Found via the 2026-09-07 Postgres
 * verification pass (§ Phase 16 gap-rectification): every Serializable
 * transaction in this codebase was returning a raw 500 to the "losing"
 * side of a genuine race on real Postgres, silently, because nothing
 * caught and retried Prisma's P2034 ("Transaction failed due to a write
 * conflict or a deadlock. Please retry your transaction.").
 */
export async function withSerializableRetry<T>(fn: () => Promise<T>): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      const isSerializationFailure = err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2034";
      if (!isSerializationFailure) {
        throw err;
      }
    }
  }
  throw lastError;
}
