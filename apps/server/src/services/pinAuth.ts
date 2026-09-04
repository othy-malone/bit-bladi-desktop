import bcrypt from "bcryptjs";
import { findAllActiveUsers } from "../repositories/userRepository.js";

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

/** Bcrypt hashes can't be uniqueness-constrained in the DB, so unique PINs are enforced here at creation/update time. */
export async function isPinTaken(pin: string, excludeUserId?: string): Promise<boolean> {
  const users = await findAllActiveUsers();
  for (const user of users) {
    if (user.id === excludeUserId) continue;
    if (await bcrypt.compare(pin, user.pinHash)) {
      return true;
    }
  }
  return false;
}
