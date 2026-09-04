import type { Request, Response } from "express";
import * as settingsService from "../services/settingsService.js";

export async function getSettingsHandler(_req: Request, res: Response) {
  res.json({ data: await settingsService.getSettings() });
}
