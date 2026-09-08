import { afterAll, beforeAll, describe, expect, it } from "vitest";
import bcrypt from "bcryptjs";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";

const app = createApp();

// Distinct from shift.test.ts's 1601-1608 range — see printer.test.ts's
// comment on its own PIN constants for why a collision here is a real,
// reproducible bug (findUserByPin returns whichever same-PIN user was
// created first), not just theoretical: this exact "1602" collided with
// shift.test.ts's CASHIER1, so every request meant to authenticate as this
// file's MANAGER instead got a cashier's token — 403 on every MANAGE_MENU
// check, full-suite-only, never reproducing when this file ran alone.
const WAITER = { email: "img-waiter@bitbladi.dev", pin: "1611" };
const MANAGER = { email: "img-manager@bitbladi.dev", pin: "1612" };

let waiterToken: string;
let managerToken: string;
let itemId: string;

// A real 1x1 PNG (not a fake/stubbed buffer) — a real Content-Type sniff and
// a real file write on disk, same as this codebase's other "no mocks" tests.
const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
);

beforeAll(async () => {
  const waiterPinHash = await bcrypt.hash(WAITER.pin, 10);
  const managerPinHash = await bcrypt.hash(MANAGER.pin, 10);
  await prisma.user.create({ data: { name: "Img Waiter", email: WAITER.email, pinHash: waiterPinHash, role: "WAITER" } });
  await prisma.user.create({ data: { name: "Img Manager", email: MANAGER.email, pinHash: managerPinHash, role: "MANAGER" } });

  const category = await prisma.category.create({ data: { name: "Image Test Category" } });
  const item = await prisma.menuItem.create({
    data: { categoryId: category.id, name: "Image Test Dish", price: 500 },
  });
  itemId = item.id;

  waiterToken = (await request(app).post("/api/v1/auth/login").send(WAITER)).body.data.accessToken;
  managerToken = (await request(app).post("/api/v1/auth/login").send(MANAGER)).body.data.accessToken;
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("Menu item photo upload", () => {
  it("rejects a waiter uploading a photo (MANAGE_MENU only)", async () => {
    const res = await request(app)
      .post(`/api/v1/menu/items/${itemId}/image`)
      .set("Authorization", `Bearer ${waiterToken}`)
      .set("Content-Type", "image/png")
      .send(ONE_PIXEL_PNG);
    expect(res.status).toBe(403);
  });

  it("404s fetching an image before any has been uploaded", async () => {
    const res = await request(app)
      .get(`/api/v1/menu/items/${itemId}/image`)
      .set("Authorization", `Bearer ${waiterToken}`);
    expect(res.status).toBe(404);
  });

  it("rejects an unsupported image type", async () => {
    const res = await request(app)
      .post(`/api/v1/menu/items/${itemId}/image`)
      .set("Authorization", `Bearer ${managerToken}`)
      .set("Content-Type", "image/gif")
      .send(ONE_PIXEL_PNG);
    expect(res.status).toBe(400);
  });

  it("lets a manager upload a real photo, then serves back the exact same bytes", async () => {
    const upload = await request(app)
      .post(`/api/v1/menu/items/${itemId}/image`)
      .set("Authorization", `Bearer ${managerToken}`)
      .set("Content-Type", "image/png")
      .send(ONE_PIXEL_PNG);
    expect(upload.status).toBe(200);
    expect(upload.body.data.imageUrl).toBe(`/menu/items/${itemId}/image`);

    const fetched = await request(app)
      .get(`/api/v1/menu/items/${itemId}/image`)
      .set("Authorization", `Bearer ${waiterToken}`) // any authenticated staff role can view it
      .buffer()
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => cb(null, Buffer.concat(chunks)));
      });
    expect(fetched.status).toBe(200);
    expect(fetched.headers["content-type"]).toBe("image/png");
    expect(fetched.body as Buffer).toEqual(ONE_PIXEL_PNG);

    // The menu the waiter actually sees now carries the same imageUrl.
    const menu = await request(app).get("/api/v1/menu");
    const dish = menu.body.data.flatMap((c: { items: { id: string }[] }) => c.items).find((i: { id: string }) => i.id === itemId);
    expect(dish.imageUrl).toBe(`/menu/items/${itemId}/image`);
  });

  it("re-uploading replaces the old photo rather than leaving it alongside the new one", async () => {
    const RED_PIXEL_PNG = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
      "base64"
    );
    const upload = await request(app)
      .post(`/api/v1/menu/items/${itemId}/image`)
      .set("Authorization", `Bearer ${managerToken}`)
      .set("Content-Type", "image/png")
      .send(RED_PIXEL_PNG);
    expect(upload.status).toBe(200);

    const fetched = await request(app)
      .get(`/api/v1/menu/items/${itemId}/image`)
      .set("Authorization", `Bearer ${waiterToken}`)
      .buffer()
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => cb(null, Buffer.concat(chunks)));
      });
    expect(fetched.body as Buffer).toEqual(RED_PIXEL_PNG); // the new photo, not the first one
  });

  it("lets a manager remove the photo, after which it 404s again", async () => {
    const del = await request(app)
      .delete(`/api/v1/menu/items/${itemId}/image`)
      .set("Authorization", `Bearer ${managerToken}`);
    expect(del.status).toBe(200);
    expect(del.body.data.imageUrl).toBeNull();

    const fetched = await request(app)
      .get(`/api/v1/menu/items/${itemId}/image`)
      .set("Authorization", `Bearer ${waiterToken}`);
    expect(fetched.status).toBe(404);
  });
});
