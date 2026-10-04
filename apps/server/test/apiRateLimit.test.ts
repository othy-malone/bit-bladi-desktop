import { afterAll, beforeAll, describe, expect, it } from "vitest";
import bcrypt from "bcryptjs";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { isExemptFromApiLimit } from "../src/middleware/rateLimit.js";

/**
 * 2026-10-04: a Reports screen polling every 10 s used up the PC's whole
 * request budget, and then sign-in itself was refused with "Too many
 * incorrect PINs" although the PIN was right. Sign-in must stay reachable,
 * and the general limit must never pose as the wrong-PIN lockout.
 */
const app = createApp();
const USER = { email: "rl-manager@bitbladi.dev", pin: "739154" };

beforeAll(async () => {
  await prisma.user.create({
    data: { name: "RL Manager", email: USER.email, pinHash: await bcrypt.hash(USER.pin, 10), role: "MANAGER" },
  });
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("general API rate limit", () => {
  it("never counts sign-in, sign-out or the sign-in screen's own checks", () => {
    for (const path of ["/auth/login", "/auth/logout", "/auth/setup-status", "/health"]) {
      expect(isExemptFromApiLimit(path)).toBe(true);
    }
    expect(isExemptFromApiLimit("/menu")).toBe(false);
    expect(isExemptFromApiLimit("/reports/products")).toBe(false);
  });

  it("once the budget is used up, says so honestly — and the right PIN still signs in", async () => {
    // Use up the whole 600-request budget for this address.
    let lastStatus = 200;
    for (let i = 0; i < 600 && lastStatus !== 429; i++) {
      lastStatus = (await request(app).get("/api/v1/menu")).status;
    }
    const blocked = await request(app).get("/api/v1/menu");
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe("TOO_MANY_REQUESTS");
    expect(blocked.body.error.message).not.toMatch(/PIN/i);
    expect(blocked.body.error.retryAfterSeconds).toBeGreaterThan(0);

    const login = await request(app).post("/api/v1/auth/login").send(USER);
    expect(login.status).toBe(200);
    expect(login.body.data.accessToken).toBeTruthy();
  }, 120_000);
});
