import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// PIN sign-in compares the typed PIN with every active user's bcrypt hash (a
// hash can't be looked up). The shared test.db holds every other test file's
// users too — dozens, vs. the restaurant's handful — and several tests here
// sign in or change a PIN repeatedly, so give them room when the whole suite runs.
vi.setConfig({ testTimeout: 120_000 });
import bcrypt from "bcryptjs";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";

/**
 * Production hardening C2/M3: weak PINs, forced PIN changes, PINs other
 * people set or have seen, failed sign-ins on record, first-run setup.
 * No PIN value ever appears in a response message or the audit log.
 */

const app = createApp();

// Distinct from every other test file's PINs (test.db is shared, and PIN
// sign-in looks the PIN up across all active users).
const MANAGER = { email: "pinsec-manager@bitbladi.dev", pin: "527106" };
const WEAK_WAITER = { email: "pinsec-weak@bitbladi.dev", pin: "8642" }; // a common PIN
const HOLDER = { email: "pinsec-holder@bitbladi.dev", pin: "6150" };

let managerToken: string;

async function login(pin: string) {
  return request(app).post("/api/v1/auth/login").send({ pin });
}

beforeAll(async () => {
  const hash = (pin: string) => bcrypt.hash(pin, 10);
  await prisma.user.create({ data: { name: "PinSec Manager", email: MANAGER.email, pinHash: await hash(MANAGER.pin), role: "MANAGER" } });
  await prisma.user.create({ data: { name: "PinSec Weak", email: WEAK_WAITER.email, pinHash: await hash(WEAK_WAITER.pin), role: "WAITER" } });
  await prisma.user.create({ data: { name: "PinSec Holder", email: HOLDER.email, pinHash: await hash(HOLDER.pin), role: "CASHIER" } });
  managerToken = (await login(MANAGER.pin)).body.data.accessToken;
}, 60_000);

afterAll(async () => {
  await prisma.$disconnect();
});

describe("a weak PIN", () => {
  let restricted: { accessToken: string; refreshToken: string };

  it("still signs in, but the session can do nothing except change the PIN", async () => {
    const res = await login(WEAK_WAITER.pin);
    expect(res.status).toBe(200);
    expect(res.body.data.user.mustChangePin).toBe(true);
    restricted = res.body.data;

    const tables = await request(app).get("/api/v1/tables").set("Authorization", `Bearer ${restricted.accessToken}`);
    expect(tables.status).toBe(403);
    expect(tables.body.error.code).toBe("PIN_CHANGE_REQUIRED");

    const me = await request(app).get("/api/v1/auth/me").set("Authorization", `Bearer ${restricted.accessToken}`);
    expect(me.status).toBe(200);
    expect(me.body.data.mustChangePin).toBe(true);
  });

  it("stays restricted after the session is refreshed", async () => {
    const refreshed = await request(app).post("/api/v1/auth/refresh").send({ refreshToken: restricted.refreshToken });
    expect(refreshed.status).toBe(200);
    restricted = refreshed.body.data;
    const tables = await request(app).get("/api/v1/tables").set("Authorization", `Bearer ${restricted.accessToken}`);
    expect(tables.status).toBe(403);
  });

  it("refuses a wrong current PIN, another weak PIN, and a PIN someone else has — without saying whose", async () => {
    const auth = { Authorization: `Bearer ${restricted.accessToken}` };

    const wrongCurrent = await request(app).post("/api/v1/auth/change-pin").set(auth).send({ currentPin: "8641", newPin: "6049" });
    expect(wrongCurrent.status).toBe(400);

    const weak = await request(app).post("/api/v1/auth/change-pin").set(auth).send({ currentPin: WEAK_WAITER.pin, newPin: "1234" });
    expect(weak.status).toBe(400);
    expect(weak.body.error.message).toMatch(/too easy to guess/);
    expect(weak.body.error.message).not.toContain("1234");

    const taken = await request(app).post("/api/v1/auth/change-pin").set(auth).send({ currentPin: WEAK_WAITER.pin, newPin: HOLDER.pin });
    expect(taken.status).toBe(409);
    expect(taken.body.error.message).toBe("That PIN can't be used. Choose a different PIN.");
    // Its holder's PIN has now been seen by someone else: they must change it too.
    expect((await prisma.user.findUniqueOrThrow({ where: { email: HOLDER.email } })).mustChangePin).toBe(true);
  });

  it("a good new PIN lifts the restriction, ends the old sessions, and replaces the old PIN", async () => {
    const res = await request(app)
      .post("/api/v1/auth/change-pin")
      .set("Authorization", `Bearer ${restricted.accessToken}`)
      .send({ currentPin: WEAK_WAITER.pin, newPin: "6049" });
    expect(res.status).toBe(200);
    expect(res.body.data.user.mustChangePin).toBe(false);

    const tables = await request(app).get("/api/v1/tables").set("Authorization", `Bearer ${res.body.data.accessToken}`);
    expect(tables.status).toBe(200);

    const oldSession = await request(app).post("/api/v1/auth/refresh").send({ refreshToken: restricted.refreshToken });
    expect(oldSession.status).toBe(401);

    expect((await login(WEAK_WAITER.pin)).status).toBe(401);
    const fresh = await login("6049");
    expect(fresh.status).toBe(200);
    expect(fresh.body.data.user.mustChangePin).toBe(false);
  });
});

describe("PINs a manager sets", () => {
  it("must follow the policy: no easy PINs, and 6 digits for managers", async () => {
    const auth = { Authorization: `Bearer ${managerToken}` };
    const easy = await request(app).post("/api/v1/users").set(auth).send({ name: "Easy", pin: "2222", role: "WAITER" });
    expect(easy.status).toBe(400);
    const short = await request(app).post("/api/v1/users").set(auth).send({ name: "Short", pin: "4927", role: "MANAGER" });
    expect(short.status).toBe(400);
    expect(short.body.error.message).toMatch(/6-digit/);
  });

  it("are only a starting PIN: the new person must choose their own at first sign-in", async () => {
    const created = await request(app)
      .post("/api/v1/users")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ name: "New Starter", pin: "4927", role: "WAITER" });
    expect(created.status).toBe(201);
    expect(created.body.data.mustChangePin).toBe(true);

    const first = await login("4927");
    expect(first.status).toBe(200);
    expect(first.body.data.user.mustChangePin).toBe(true);
    const tables = await request(app).get("/api/v1/tables").set("Authorization", `Bearer ${first.body.data.accessToken}`);
    expect(tables.status).toBe(403);
  });
});

describe("sign-in records and first-run setup", () => {
  it("records a failed sign-in in the audit log, without the PIN that was typed", async () => {
    const before = new Date();
    const res = await login("5318");
    expect(res.status).toBe(401);
    const row = await prisma.auditLog.findFirst({
      where: { action: "LOGIN_FAILED", createdAt: { gte: before } },
      orderBy: { createdAt: "desc" },
    });
    expect(row).not.toBeNull();
    expect(JSON.stringify(row)).not.toContain("5318");
  });

  it("only allows first-run setup on an install with no accounts", async () => {
    const status = await request(app).get("/api/v1/auth/setup-status");
    expect(status.status).toBe(200);
    expect(status.body.data.needsSetup).toBe(false);

    const setup = await request(app).post("/api/v1/auth/setup").send({ name: "Intruder", pin: "418263" });
    expect(setup.status).toBe(409);
    expect(await prisma.user.count({ where: { name: "Intruder" } })).toBe(0);
  });
});
