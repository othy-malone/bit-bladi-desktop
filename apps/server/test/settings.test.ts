import { afterAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";

const app = createApp();

afterAll(async () => {
  await prisma.$disconnect();
});

describe("GET /api/v1/settings", () => {
  it("is public and returns parsed hours/socials", async () => {
    await prisma.restaurantSettings.upsert({
      where: { id: "default" },
      update: {},
      create: {
        id: "default",
        name: "Bit Bladi",
        phone: "+254 700 000000",
        address: "Nairobi, Kenya",
        hours: JSON.stringify({ mon: "10:00-22:00" }),
        socials: JSON.stringify({ instagram: "https://instagram.com/bitbladi" }),
      },
    });

    const res = await request(app).get("/api/v1/settings");
    expect(res.status).toBe(200);
    expect(res.body.data.name).toBe("Bit Bladi");
    expect(res.body.data.hours).toEqual(expect.objectContaining({ mon: "10:00-22:00" }));
    expect(res.body.data.socials.instagram).toContain("instagram.com");
  });
});
