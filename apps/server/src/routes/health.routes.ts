import { Router } from "express";
import { APP_VERSION } from "@bit-bladi/types";
import { prisma } from "../lib/prisma.js";

const router = Router();

/**
 * HEALTHY only when the server AND its database answer (production hardening
 * M5) — a server that is up but can't reach its database used to say "ok".
 * No credentials, paths or error details in the answer.
 */
router.get("/health", async (_req, res) => {
  try {
    await prisma.$queryRawUnsafe("SELECT 1");
    res.json({ data: { status: "HEALTHY", database: "ok", version: APP_VERSION } });
  } catch {
    res.status(503).json({ data: { status: "DATABASE_UNAVAILABLE", database: "unavailable", version: APP_VERSION } });
  }
});

export default router;
