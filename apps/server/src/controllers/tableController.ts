import type { Request, Response } from "express";
import * as tableService from "../services/tableService.js";

function requestContext(req: Request) {
  return { ip: req.ip, userAgent: req.headers["user-agent"] };
}

export async function listTablesHandler(_req: Request, res: Response) {
  const tables = await tableService.listTables();
  res.json({ data: tables });
}

export async function getTableHandler(req: Request, res: Response) {
  const table = await tableService.getTable(req.params.id!);
  res.json({ data: table });
}

export async function printBillHandler(req: Request, res: Response) {
  const reprint = Boolean((req.body as { reprint?: boolean } | undefined)?.reprint);
  await tableService.printBill(req.params.id!, req.user!.id, reprint, requestContext(req), res);
}
