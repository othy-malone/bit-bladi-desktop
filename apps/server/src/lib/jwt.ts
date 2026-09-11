import crypto from "node:crypto";
import jwt, { type SignOptions } from "jsonwebtoken";
import { env } from "./env.js";
import type { Role } from "@bit-bladi/types";

export interface AccessTokenPayload {
  sub: string; // user id
  role: Role;
  /** "PIN change required": this session may only change its own PIN (middleware/auth.ts). */
  pcr?: boolean;
}

const JWT_ALGORITHM = "HS256" as const;

export function signAccessToken(payload: AccessTokenPayload): string {
  // env.JWT_ACCESS_TTL is a free-form validated string (e.g. "15m"); jsonwebtoken's
  // types want its own narrower template-literal type, so this cast is safe.
  const options: SignOptions = {
    expiresIn: env.JWT_ACCESS_TTL as SignOptions["expiresIn"],
    algorithm: JWT_ALGORITHM,
  };
  return jwt.sign(payload, env.JWT_ACCESS_SECRET, options);
}

export function verifyAccessToken(token: string): AccessTokenPayload {
  // Explicit algorithm allowlist (defense in depth) — without this,
  // verification relies on jsonwebtoken's library default rather than
  // pinning what this app actually signs with, which is more fragile
  // against a future refactor than an explicit list.
  return jwt.verify(token, env.JWT_ACCESS_SECRET, { algorithms: [JWT_ALGORITHM] }) as AccessTokenPayload;
}

/**
 * Refresh tokens are opaque random strings, not JWTs — only their SHA-256
 * hash is stored (RefreshToken.tokenHash), so a leaked database dump
 * cannot be used to forge sessions. Revoking a session is a DB update, not
 * a JWT blocklist.
 */
export function generateRefreshToken(): { token: string; tokenHash: string } {
  const token = crypto.randomBytes(48).toString("hex");
  return { token, tokenHash: hashRefreshToken(token) };
}

export function hashRefreshToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

const UNIT_MS: Record<"s" | "m" | "h" | "d", number> = {
  s: 1000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};

export function refreshTokenExpiryDate(): Date {
  const match = /^(\d+)([smhd])$/.exec(env.JWT_REFRESH_TTL);
  const amount = match ? Number(match[1]) : 30;
  const unit = (match?.[2] as keyof typeof UNIT_MS | undefined) ?? "d";
  return new Date(Date.now() + amount * UNIT_MS[unit]);
}
