import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import type { PrismaClient, User } from "@prisma/client";
import { pinPolicyError } from "@bit-bladi/validation";
import { AppError } from "../lib/AppError.js";
import { isSqlite } from "../lib/env.js";

/**
 * A fresh install has no accounts. The first person to open it creates the
 * Owner account on screen and chooses its PIN — nothing is generated, logged
 * or written to a file, so the only copy of that PIN is in the Owner's head.
 *
 * Only possible while the database has no users at all (checked inside the
 * transaction, so two screens racing to set up can't both succeed). Also
 * opens the first business day, which needs an Owner to have opened it.
 */
export async function createFirstOwner(db: PrismaClient, input: { name: string; pin: string }): Promise<User> {
  const policyError = pinPolicyError(input.pin, "OWNER");
  if (policyError) {
    throw AppError.badRequest(policyError);
  }
  const pinHash = await bcrypt.hash(input.pin, 10);

  return db.$transaction(
    async (tx) => {
      if ((await tx.user.count()) > 0) {
        throw new AppError(409, "SETUP_ALREADY_DONE", "This POS is already set up. Sign in with your PIN.");
      }
      const owner = await tx.user.create({
        data: { name: input.name.trim(), email: `${randomUUID()}@staff.local`, pinHash, role: "OWNER" },
      });
      if (!(await tx.businessDay.findFirst({ where: { isClosed: false } }))) {
        await tx.businessDay.create({ data: { openedById: owner.id } });
      }
      return owner;
    },
    isSqlite ? undefined : { isolationLevel: "Serializable" }
  );
}
