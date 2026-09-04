import type { Request, Response } from "express";
import * as auditService from "../services/auditService.js";

export async function listAuditLogsHandler(req: Request, res: Response) {
  const cursor = typeof req.query.cursor === "string" ? req.query.cursor : undefined;
  const page = await auditService.listAuditLogs(cursor);
  res.json({ data: page });
}
