import type { Request, Response } from "express";
import * as tableService from "../services/tableService.js";

function requestContext(req: Request) {
  return { ip: req.ip, userAgent: req.headers["user-agent"] };
}

export async function listTablesHandler(_req: Request, res: Response) {
  const tables = await tableService.listTables();
  res.json({ data: tables });
}

export async function listTablesForManagementHandler(_req: Request, res: Response) {
  const tables = await tableService.listTablesForManagement();
  res.json({ data: tables });
}

export async function getTableHandler(req: Request, res: Response) {
  const table = await tableService.getTable(req.params.id!);
  res.json({ data: table });
}

export async function createTableHandler(req: Request, res: Response) {
  const table = await tableService.createTable(req.body, req.user!.id, requestContext(req));
  res.status(201).json({ data: table });
}

export async function updateTableHandler(req: Request, res: Response) {
  const table = await tableService.updateTable(req.params.id!, req.body, req.user!.id, requestContext(req));
  res.json({ data: table });
}

export async function printBillHandler(req: Request, res: Response) {
  const { reprint, reason } = req.body as { reprint?: boolean; reason?: string };
  const result = await tableService.printBill(
    req.params.id!,
    req.user!,
    Boolean(reprint),
    reason,
    requestContext(req)
  );
  res.json({ data: result });
}
