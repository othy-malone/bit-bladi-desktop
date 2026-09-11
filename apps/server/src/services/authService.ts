import bcrypt from "bcryptjs";
import type { User } from "@prisma/client";
import { pinPolicyError, pinWeakness } from "@bit-bladi/validation";
import type { ChangePinInput, SetupOwnerInput } from "@bit-bladi/validation";
import type { Role, SetupStatusDto } from "@bit-bladi/types";
import { AppError } from "../lib/AppError.js";
import { prisma } from "../lib/prisma.js";
import { logger } from "../lib/logger.js";
import {
  generateRefreshToken,
  hashRefreshToken,
  refreshTokenExpiryDate,
  signAccessToken,
} from "../lib/jwt.js";
import { clearFailedPins, recordFailedPin } from "../lib/loginProtection.js";
import { findUserById } from "../repositories/userRepository.js";
import { assertPinAvailable, findUserByPin } from "./pinAuth.js";
import {
  createRefreshToken,
  findActiveRefreshToken,
  revokeAllUserRefreshTokens,
  revokeRefreshToken,
} from "../repositories/refreshTokenRepository.js";
import { recordAuditLog } from "./auditService.js";
import { toPublicUser } from "./userMapper.js";
import { createFirstOwner } from "../bootstrap/firstOwner.js";

export interface RequestContext {
  ip?: string | null;
  userAgent?: string | null;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Access + refresh token for this person. A session for someone who must
 * change their PIN carries the `pcr` claim, which middleware/auth.ts turns
 * into "you may only change your PIN" on every other route.
 */
async function issueSession(user: User) {
  const accessToken = signAccessToken({
    sub: user.id,
    role: user.role as Role,
    ...(user.mustChangePin ? { pcr: true } : {}),
  });
  const { token: refreshToken, tokenHash } = generateRefreshToken();
  await createRefreshToken(user.id, tokenHash, refreshTokenExpiryDate());
  return { user: toPublicUser(user), accessToken, refreshToken };
}

export async function loginWithPin(pin: string, ctx: RequestContext) {
  let user = await findUserByPin(pin);

  if (!user) {
    // Recorded for the Audit Log — never the PIN that was typed.
    const { consecutiveFailures, delayMs } = recordFailedPin(ctx.ip);
    await recordAuditLog({
      userId: null,
      action: "LOGIN_FAILED",
      entityType: "Auth",
      entityId: "pin-login",
      newValue: { consecutiveFailures },
      ip: ctx.ip,
      userAgent: ctx.userAgent,
    });
    if (delayMs > 0) await sleep(delayMs);
    throw new AppError(401, "INVALID_CREDENTIALS", "Incorrect PIN");
  }

  const failuresBefore = clearFailedPins(ctx.ip);

  // Sign-in is the only moment a weak PIN can be seen — the database only
  // ever holds its hash. It still signs in (nobody is locked out of their
  // shift), but that session can do nothing until a new PIN is chosen.
  if (!user.mustChangePin && pinWeakness(pin)) {
    user = await prisma.user.update({ where: { id: user.id }, data: { mustChangePin: true } });
  }

  const session = await issueSession(user);

  const details: Record<string, unknown> = {};
  if (user.mustChangePin) details.pinChangeRequired = true;
  // Someone got in right after a run of wrong PINs — worth a manager's look.
  if (failuresBefore >= 5) details.afterFailedAttempts = failuresBefore;
  await recordAuditLog({
    userId: user.id,
    action: "LOGIN",
    entityType: "User",
    entityId: user.id,
    newValue: Object.keys(details).length ? details : undefined,
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  return session;
}

export async function refresh(refreshToken: string) {
  const tokenHash = hashRefreshToken(refreshToken);
  const stored = await findActiveRefreshToken(tokenHash);

  if (!stored) {
    throw new AppError(401, "INVALID_REFRESH_TOKEN", "Session expired, please log in again");
  }
  if (!stored.user.isActive) {
    await revokeRefreshToken(stored.id);
    throw new AppError(401, "INVALID_REFRESH_TOKEN", "Session expired, please log in again");
  }

  // Rotate: revoke the used token and issue a new one, so a stolen refresh
  // token can only be replayed once before detection is possible. The new
  // session keeps any "must change PIN" restriction (read from the user row).
  await revokeRefreshToken(stored.id);
  return issueSession(stored.user);
}

export async function logout(refreshToken: string, ctx: RequestContext) {
  const tokenHash = hashRefreshToken(refreshToken);
  const stored = await findActiveRefreshToken(tokenHash);

  if (stored) {
    await revokeRefreshToken(stored.id);
    await recordAuditLog({
      userId: stored.userId,
      action: "LOGOUT",
      entityType: "User",
      entityId: stored.userId,
      ip: ctx.ip,
      userAgent: ctx.userAgent,
    });
  }
}

export async function getMe(userId: string) {
  const user = await findUserById(userId);
  if (!user || !user.isActive) {
    throw AppError.unauthorized();
  }
  return toPublicUser(user);
}

/**
 * A person changing their own PIN — the only thing a must-change-PIN session
 * can do. The current PIN proves it's really them at the terminal. Every
 * other session they have is signed out, and a fresh, unrestricted one is
 * returned.
 */
export async function changePin(userId: string, input: ChangePinInput, ctx: RequestContext) {
  const user = await findUserById(userId);
  if (!user || !user.isActive) {
    throw AppError.unauthorized();
  }
  if (!(await bcrypt.compare(input.currentPin, user.pinHash))) {
    await recordAuditLog({
      userId: user.id,
      action: "PIN_CHANGE_FAILED",
      entityType: "User",
      entityId: user.id,
      ip: ctx.ip,
      userAgent: ctx.userAgent,
    });
    throw new AppError(400, "INVALID_CURRENT_PIN", "Your current PIN is incorrect.");
  }
  if (input.newPin === input.currentPin) {
    throw AppError.badRequest("Choose a PIN that is different from your current one.");
  }
  const policyError = pinPolicyError(input.newPin, user.role as Role);
  if (policyError) {
    throw AppError.badRequest(policyError);
  }
  await assertPinAvailable(input.newPin, user.id, { actorId: user.id, ...ctx });

  const updated = await prisma.user.update({
    where: { id: user.id },
    data: { pinHash: await bcrypt.hash(input.newPin, 10), mustChangePin: false },
  });
  await revokeAllUserRefreshTokens(user.id);

  await recordAuditLog({
    userId: user.id,
    action: "PIN_CHANGED",
    entityType: "User",
    entityId: user.id,
    newValue: { changedBy: "self" },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  return issueSession(updated);
}

export async function getSetupStatus(): Promise<SetupStatusDto> {
  return { needsSetup: (await prisma.user.count()) === 0 };
}

/** First launch of a fresh install — see bootstrap/firstOwner.ts. */
export async function setupOwner(input: SetupOwnerInput, ctx: RequestContext) {
  const owner = await createFirstOwner(prisma, input);
  await recordAuditLog({
    userId: owner.id,
    action: "OWNER_SET_UP",
    entityType: "User",
    entityId: owner.id,
    newValue: { name: owner.name },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });
  logger.info("First Owner account created from the setup screen");
  return issueSession(owner);
}
