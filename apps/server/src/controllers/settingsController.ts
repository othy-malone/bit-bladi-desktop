import type { Request, Response } from "express";
import * as settingsService from "../services/settingsService.js";
import type { UpdateSettingsInput } from "@bit-bladi/validation";

function requestContext(req: Request) {
  return { ip: req.ip, userAgent: req.headers["user-agent"] };
}

export async function getSettingsHandler(_req: Request, res: Response) {
  res.json({ data: await settingsService.getSettings() });
}

export async function updateSettingsHandler(req: Request, res: Response) {
  const updated = await settingsService.updateSettings(req.body as UpdateSettingsInput, req.user!, requestContext(req));
  res.json({ data: updated });
}
