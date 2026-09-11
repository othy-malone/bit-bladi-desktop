import type { Request, Response } from "express";
import * as backupService from "../services/backupService.js";

export async function listBackupsHandler(_req: Request, res: Response) {
  res.json({ data: await backupService.listBackups() });
}

export async function createBackupHandler(_req: Request, res: Response) {
  res.status(201).json({ data: await backupService.createBackup("MANUAL") });
}

export async function backupStatusHandler(_req: Request, res: Response) {
  res.json({ data: await backupService.getBackupStatus() });
}
