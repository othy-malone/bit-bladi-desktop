import { afterAll, beforeAll, describe, expect, it } from "vitest";
import bcrypt from "bcryptjs";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";

const app = createApp();

// Must pass the PIN policy (packages/validation/src/pin.ts): a weak PIN still
// signs in, but with a session restricted to changing it — see pinSecurity.test.ts.
const WAITER = { email: "test-waiter@bitbladi.dev", pin: "9817" };

beforeAll(async () => {
  const pinHash = await bcrypt.hash(WAITER.pin, 10);
  await prisma.user.create({
    data: { name: "Test Waiter", email: WAITER.email, pinHash, role: "WAITER" },
  });
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("POST /api/v1/auth/login", () => {
  it("rejects an unknown PIN", async () => {
    const res = await request(app).post("/api/v1/auth/login").send({ pin: "0000" });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("INVALID_CREDENTIALS");
  });

  it("rejects a malformed request body", async () => {
    const res = await request(app).post("/api/v1/auth/login").send({ pin: "abc" });
    expect(res.status).toBe(400);
  });

  it("logs in with correct PIN and returns tokens + public user", async () => {
    const res = await request(app).post("/api/v1/auth/login").send(WAITER);
    expect(res.status).toBe(200);
    expect(res.body.data.accessToken).toBeTypeOf("string");
    expect(res.body.data.refreshToken).toBeTypeOf("string");
    expect(res.body.data.user).toMatchObject({ email: WAITER.email, role: "WAITER" });
    expect(res.body.data.user.pinHash).toBeUndefined();
  });
});

describe("GET /api/v1/auth/me", () => {
  it("rejects a request with no token", async () => {
    const res = await request(app).get("/api/v1/auth/me");
    expect(res.status).toBe(401);
  });

  it("rejects an invalid token", async () => {
    const res = await request(app).get("/api/v1/auth/me").set("Authorization", "Bearer not-a-real-token");
    expect(res.status).toBe(401);
  });

  it("returns the current user for a valid token", async () => {
    const login = await request(app).post("/api/v1/auth/login").send(WAITER);
    const res = await request(app)
      .get("/api/v1/auth/me")
      .set("Authorization", `Bearer ${login.body.data.accessToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data.email).toBe(WAITER.email);
  });
});

describe("POST /api/v1/auth/refresh", () => {
  it("rotates the refresh token and issues a new access token", async () => {
    const login = await request(app).post("/api/v1/auth/login").send(WAITER);
    const refreshRes = await request(app)
      .post("/api/v1/auth/refresh")
      .send({ refreshToken: login.body.data.refreshToken });
    expect(refreshRes.status).toBe(200);
    expect(refreshRes.body.data.accessToken).toBeTypeOf("string");
    expect(refreshRes.body.data.refreshToken).not.toBe(login.body.data.refreshToken);

    // the old refresh token must now be dead (rotation)
    const reuse = await request(app)
      .post("/api/v1/auth/refresh")
      .send({ refreshToken: login.body.data.refreshToken });
    expect(reuse.status).toBe(401);
  });
});

describe("POST /api/v1/auth/logout", () => {
  it("revokes the refresh token so it can no longer be used", async () => {
    const login = await request(app).post("/api/v1/auth/login").send(WAITER);
    await request(app).post("/api/v1/auth/logout").send({ refreshToken: login.body.data.refreshToken });

    const refreshRes = await request(app)
      .post("/api/v1/auth/refresh")
      .send({ refreshToken: login.body.data.refreshToken });
    expect(refreshRes.status).toBe(401);
  });
});

describe("role-based access control", () => {
  it("blocks an inactive user from logging in", async () => {
    const pinHash = await bcrypt.hash("9922", 10);
    await prisma.user.create({
      data: {
        name: "Disabled User",
        email: "disabled@bitbladi.dev",
        pinHash,
        role: "WAITER",
        isActive: false,
      },
    });
    const res = await request(app).post("/api/v1/auth/login").send({ pin: "9922" });
    expect(res.status).toBe(401);
  });
});
