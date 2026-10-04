import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { isPrivilegedRole, pinPolicyError } from "@bit-bladi/validation";
import type { CreateUserInput, UpdateUserInput } from "@bit-bladi/validation";
import type { Role } from "@bit-bladi/types";
import { AppError } from "../lib/AppError.js";
import { prisma } from "../lib/prisma.js";
import * as userRepository from "../repositories/userRepository.js";
import { assertPinAvailable } from "./pinAuth.js";
import { recordAuditLog } from "./auditService.js";
import { revokeAllUserRefreshTokens } from "../repositories/refreshTokenRepository.js";
import { toPublicUser } from "./userMapper.js";
import type { RequestContext } from "./authService.js";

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

function assertPinPolicy(pin: string, role: Role) {
  const error = pinPolicyError(pin, role);
  if (error) {
    throw AppError.badRequest(error);
  }
}

/**
 * The PIN a manager types for someone else is known to that manager, so the
 * new person must replace it with their own at their first sign-in
 * (mustChangePin — the server refuses everything else until they do).
 */
export async function createUser(
  input: CreateUserInput,
  actor: { id: string; role: Role },
  ctx: RequestContext
) {
  assertCanTargetRole(actor.role, input.role);
  assertPinPolicy(input.pin, input.role);
  await assertPinAvailable(input.pin, undefined, { actorId: actor.id, ...ctx });

  const pinHash = await bcrypt.hash(input.pin, 10);
  const user = await prisma.user.create({
    data: {
      name: input.name,
      // Staff sign in with a PIN, not an email — the column stays (unique,
      // required by the schema) purely as an internal identifier, so this
      // never needs to be shown to or entered by a manager. crypto.randomUUID
      // guarantees uniqueness with no DB round-trip needed to check for one.
      email: `${randomUUID()}@staff.local`,
      pinHash,
      role: input.role,
      // "Waitress" is a title on a WAITER (validated in createUserSchema).
      staffTitle: input.role === "WAITER" ? (input.title ?? null) : null,
      mustChangePin: true,
    },
  });

  await recordAuditLog({
    userId: actor.id,
    action: "USER_CREATED",
    entityType: "User",
    entityId: user.id,
    newValue: { name: user.name, email: user.email, role: user.role, title: user.staffTitle },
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
  // A deleted account can't be enabled, renamed or given a new PIN.
  if (!existing || existing.deletedAt) {
    throw AppError.notFound("User not found");
  }

  assertCanTargetRole(actor.role, existing.role as Role);
  if (input.role) {
    assertCanTargetRole(actor.role, input.role);
  }

  const { pin, title, ...rest } = input;
  const targetRole = (input.role ?? existing.role) as Role;
  const data: {
    name?: string;
    role?: string;
    isActive?: boolean;
    pinHash?: string;
    mustChangePin?: boolean;
    staffTitle?: string | null;
  } = {
    ...rest,
  };

  // Waiter <-> Waitress. A title only ever sits on a WAITER, so moving
  // someone to another role drops it.
  if (title !== undefined) {
    if (title !== null && targetRole !== "WAITER") {
      throw AppError.badRequest("Only a waiter can be titled Waitress");
    }
    data.staffTitle = title;
  } else if (input.role && input.role !== "WAITER" && existing.staffTitle) {
    data.staffTitle = null;
  }

  if (pin) {
    assertPinPolicy(pin, targetRole);
    await assertPinAvailable(pin, id, { actorId: actor.id, ...ctx });
    data.pinHash = await bcrypt.hash(pin, 10);
    // A PIN set for someone else is known to whoever set it.
    data.mustChangePin = id !== actor.id;
  } else if (input.role && isPrivilegedRole(input.role) && !isPrivilegedRole(existing.role as Role)) {
    // Promoted to owner/manager: their current PIN may be only 4 digits.
    data.mustChangePin = true;
  }

  const updated = await prisma.user.update({ where: { id }, data });

  // A deactivated user must lose access immediately, not just at their next
  // login attempt — an outstanding refresh token would otherwise keep
  // minting fresh access tokens until it naturally expires (see also the
  // isActive check in authService.refresh, which is the load-bearing fix;
  // this makes the effect immediate instead of lazy). Same for someone whose
  // PIN was just reset by another person: their open sessions end now.
  if ((existing.isActive && input.isActive === false) || (pin && id !== actor.id)) {
    await revokeAllUserRefreshTokens(id);
  }

  await recordAuditLog({
    userId: actor.id,
    action: "USER_UPDATED",
    entityType: "User",
    entityId: id,
    oldValue: { name: existing.name, role: existing.role, title: existing.staffTitle, isActive: existing.isActive },
    newValue: {
      ...rest,
      ...(data.staffTitle !== undefined ? { title: data.staffTitle } : {}),
      pinChanged: Boolean(pin),
      mustChangePin: data.mustChangePin,
    },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  return toPublicUser(updated);
}

/**
 * "Delete permanently" (product decision 2026-10-04). Unlike Disable, which
 * a manager can undo, the account leaves Users for good: no Enable/Restore,
 * no sign-in (isActive false, sessions revoked — and an inactive user's PIN
 * is free for someone else), and nobody can assign them new work. The row
 * itself stays, name unchanged: every order, bill, payment, receipt, KOT,
 * cancellation, shift, accountability record and audit entry they took part
 * in points at it and keeps showing who it was.
 */
export async function deleteUser(id: string, actor: { id: string; role: Role }, ctx: RequestContext) {
  const existing = await userRepository.findUserById(id);
  if (!existing || existing.deletedAt) {
    throw AppError.notFound("User not found");
  }
  assertCanTargetRole(actor.role, existing.role as Role);
  if (id === actor.id) {
    throw AppError.conflict("You can't delete your own account");
  }
  if (existing.role === "OWNER" && existing.isActive) {
    const otherOwners = await prisma.user.count({
      where: { role: "OWNER", isActive: true, deletedAt: null, id: { not: id } },
    });
    if (otherOwners === 0) {
      throw AppError.conflict("This is the only active Owner account, so it can't be deleted");
    }
  }
  const openShift = await prisma.cashierShift.findFirst({ where: { cashierId: id, status: "OPEN" } });
  if (openShift) {
    throw AppError.conflict(`${existing.name} still has an open cashier shift. Close it before deleting the account.`);
  }

  await prisma.user.update({ where: { id }, data: { deletedAt: new Date(), isActive: false } });
  await revokeAllUserRefreshTokens(id);

  await recordAuditLog({
    userId: actor.id,
    action: "USER_DELETED",
    entityType: "User",
    entityId: id,
    oldValue: { name: existing.name, role: existing.role, isActive: existing.isActive },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });
}
