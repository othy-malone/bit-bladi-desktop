import type { Request, Response } from "express";
import * as billService from "../services/billService.js";
import type { CreateBillInput } from "@bit-bladi/validation";

export async function createBillHandler(req: Request, res: Response) {
  const input = req.body as CreateBillInput;
  // Exactly one of the two is present (createBillSchema): a dine-in table,
  // or one online order by its session.
  const bill = input.tableSessionId
    ? await billService.getOrCreateBillForSession(input.tableSessionId, req.user!.id)
    : await billService.getOrCreateBillForTable(input.tableId!, req.user!.id);
  res.status(201).json({ data: { bill } });
}

export async function getBillHandler(req: Request, res: Response) {
  const bill = await billService.getBill(req.params.id!);
  res.json({ data: bill });
}

/** Every printed-but-unpaid bill in the restaurant, for whichever cashier is on. */
export async function pendingPrintedHandler(_req: Request, res: Response) {
  res.json({ data: await billService.listPendingPrintedBills() });
}

/** A waiter's own printed-but-unpaid bills — always scoped to the caller. */
export async function myPendingPrintedHandler(req: Request, res: Response) {
  res.json({ data: await billService.listPendingPrintedBills({ waiterId: req.user!.id }) });
}

export async function ledgerHandler(req: Request, res: Response) {
  const limit = Number(req.query.limit ?? 100);
  res.json({ data: await billService.getBillLedger(Number.isFinite(limit) ? limit : 100) });
}
