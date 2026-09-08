import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { AppError } from "../lib/AppError.js";
import * as userRepository from "../repositories/userRepository.js";
import { isPinTaken } from "./pinAuth.js";
import { recordAuditLog } from "./auditService.js";
import { revokeAllUserRefreshTokens } from "../repositories/refreshTokenRepository.js";
import { toPublicUser } from "./userMapper.js";
import type { CreateUserInput, UpdateUserInput } from "@bit-bladi/validation";
import type { RequestContext } from "./authService.js";
import type { Role } from "@bit-bladi/types";

export async function listUsers() {
  const users = await userRepository.findAllUsers();
  return users.map(toPublicUser);
}

/** §6: a MANAGER can manage users but never touch OWNER accounts — only OWNER can do that. */
export function assertCanTargetRole(actorRole: Role, targetRole: Role) {
  if (actorRole === "MANAGER" && targetRole === "OWNER") {
    throw AppError.forbidden("Managers cannot manage Owner accounts");
  }
}

export async function createUser(
  input: CreateUserInput,
  actor: { id: string; role: Role },
  ctx: RequestContext
) {
  assertCanTargetRole(actor.role, input.role);

  if (await isPinTaken(input.pin)) {
    throw AppError.conflict("This PIN is already in use by another active staff member");
  }

  const pinHash = await bcrypt.hash(input.pin, 10);
  const user = await userRepository.createUser({
    name: input.name,
    // Staff sign in with a PIN, not an email — the column stays (unique,
    // required by the schema) purely as an internal identifier, so this
    // never needs to be shown to or entered by a manager. crypto.randomUUID
    // guarantees uniqueness with no DB round-trip needed to check for one.
    email: `${randomUUID()}@staff.local`,
    pinHash,
    role: input.role,
  });

  await recordAuditLog({
    userId: actor.id,
    action: "USER_CREATED",
    entityType: "User",
    entityId: user.id,
    newValue: { name: user.name, email: user.email, role: user.role },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  return toPublicUser(user);
}

export async function updateUser(
  id: string,
  input: UpdateUserInput,
  actor: { id: string; role: Role },
  ctx: RequestContext
) {
  const existing = await userRepository.findUserById(id);
  if (!existing) {
    throw AppError.notFound("User not found");
  }

  assertCanTargetRole(actor.role, existing.role as Role);
  if (input.role) {
    assertCanTargetRole(actor.role, input.role);
  }

  const { pin, ...rest } = input;
  const data: Parameters<typeof userRepository.updateUser>[1] = { ...rest };

  if (pin) {
    if (await isPinTaken(pin, id)) {
      throw AppError.conflict("This PIN is already in use by another active staff member");
    }
    data.pinHash = await bcrypt.hash(pin, 10);
  }

  const updated = await userRepository.updateUser(id, data);

  // A deactivated user must lose access immediately, not just at their next
  // login attempt — an outstanding refresh token would otherwise keep
  // minting fresh access tokens until it naturally expires (see also the
  // isActive check in authService.refresh, which is the load-bearing fix;
  // this makes the effect immediate instead of lazy).
  if (existing.isActive && input.isActive === false) {
    await revokeAllUserRefreshTokens(id);
  }

  await recordAuditLog({
    userId: actor.id,
    action: "USER_UPDATED",
    entityType: "User",
    entityId: id,
    oldValue: { name: existing.name, role: existing.role, isActive: existing.isActive },
    newValue: { ...rest, pinChanged: Boolean(pin) },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  return toPublicUser(updated);
}
