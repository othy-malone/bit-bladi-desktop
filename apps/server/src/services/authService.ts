import { AppError } from "../lib/AppError.js";
import {
  generateRefreshToken,
  hashRefreshToken,
  refreshTokenExpiryDate,
  signAccessToken,
} from "../lib/jwt.js";
import { findUserById } from "../repositories/userRepository.js";
import { findUserByPin } from "./pinAuth.js";
import {
  createRefreshToken,
  findActiveRefreshToken,
  revokeRefreshToken,
} from "../repositories/refreshTokenRepository.js";
import { recordAuditLog } from "./auditService.js";
import { toPublicUser } from "./userMapper.js";
import type { Role } from "@bit-bladi/types";

export interface RequestContext {
  ip?: string | null;
  userAgent?: string | null;
}

export async function loginWithPin(pin: string, ctx: RequestContext) {
  const user = await findUserByPin(pin);

  if (!user) {
    throw new AppError(401, "INVALID_CREDENTIALS", "Incorrect PIN");
  }

  const accessToken = signAccessToken({ sub: user.id, role: user.role as Role });
  const { token: refreshToken, tokenHash } = generateRefreshToken();
  await createRefreshToken(user.id, tokenHash, refreshTokenExpiryDate());

  await recordAuditLog({
    userId: user.id,
    action: "LOGIN",
    entityType: "User",
    entityId: user.id,
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  return { user: toPublicUser(user), accessToken, refreshToken };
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
  // token can only be replayed once before detection is possible.
  await revokeRefreshToken(stored.id);
  const { token: newRefreshToken, tokenHash: newHash } = generateRefreshToken();
  await createRefreshToken(stored.userId, newHash, refreshTokenExpiryDate());

  const accessToken = signAccessToken({ sub: stored.user.id, role: stored.user.role as Role });

  return { user: toPublicUser(stored.user), accessToken, refreshToken: newRefreshToken };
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
