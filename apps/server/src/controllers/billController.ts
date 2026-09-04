import type { Request, Response } from "express";
import * as billService from "../services/billService.js";
import type { CreateBillInput } from "@bit-bladi/validation";

export async function createBillHandler(req: Request, res: Response) {
  const input = req.body as CreateBillInput;
  const bill = await billService.getOrCreateBillForTable(input.tableId, req.user!.id);
  res.status(201).json({ data: { bill } });
}

export async function getBillHandler(req: Request, res: Response) {
  const bill = await billService.getBill(req.params.id!);
  res.json({ data: bill });
}
