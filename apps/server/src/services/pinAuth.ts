import bcrypt from "bcryptjs";
import { AppError } from "../lib/AppError.js";
import { prisma } from "../lib/prisma.js";
import { findAllActiveUsers } from "../repositories/userRepository.js";
import { recordAuditLog } from "./auditService.js";

/**
 * Deliberately says nothing about why — "someone already has it" would tell
 * the person choosing it another staff member's PIN.
 */
export const PIN_UNAVAILABLE_MESSAGE = "That PIN can't be used. Choose a different PIN.";

/**
 * PINs are hashed (bcrypt), so they can't be looked up by an indexed DB
 * query the way an email can — this compares the entered PIN against
 * every active staff member's hash. Restaurant staff counts are small
 * (tens, not thousands), so this is fine in practice; it's the same
 * trade-off real PIN-based POS systems make.
 */
export async function findUserByPin(pin: string) {
  const users = await findAllActiveUsers();
  for (const user of users) {
    if (await bcrypt.compare(pin, user.pinHash)) {
      return user;
    }
  }
  return null;
}

/** The active user (other than excludeUserId) who already has this PIN, if any. */
export async function findPinHolder(pin: string, excludeUserId?: string) {
  const users = await findAllActiveUsers();
  for (const user of users) {
    if (user.id === excludeUserId) continue;
    if (await bcrypt.compare(pin, user.pinHash)) {
      return user;
    }
  }
  return null;
}

/** Bcrypt hashes can't be uniqueness-constrained in the DB, so unique PINs are enforced here at creation/update time. */
export async function isPinTaken(pin: string, excludeUserId?: string): Promise<boolean> {
  return (await findPinHolder(pin, excludeUserId)) !== null;
}

/**
 * Refuses a PIN that another active person already has. Because PIN sign-in
 * names no account, PINs must be unique — but refusing one inevitably tells
 * the person choosing it that the PIN is someone's. So that PIN is treated as
 * exposed: its holder must choose a new one at their next sign-in (and the
 * collision is audited, without the PIN).
 */
export async function assertPinAvailable(
  pin: string,
  excludeUserId: string | undefined,
  ctx: { actorId?: string | null; ip?: string | null; userAgent?: string | null }
): Promise<void> {
  const holder = await findPinHolder(pin, excludeUserId);
  if (!holder) return;

  await prisma.user.update({ where: { id: holder.id }, data: { mustChangePin: true } });
  await recordAuditLog({
    userId: ctx.actorId ?? null,
    action: "PIN_COLLISION",
    entityType: "User",
    entityId: holder.id,
    newValue: { holderMustChangePin: true },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });
  throw AppError.conflict(PIN_UNAVAILABLE_MESSAGE);
}
