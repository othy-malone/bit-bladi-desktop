import type { Request, Response } from "express";
import {
  DISCREPANCY_ACCOUNTABILITY,
  SHORTAGE_STAGES,
  type DiscrepancyAccountability,
  type ShortageStage,
} from "@bit-bladi/types";
import * as discrepancyService from "../services/discrepancyService.js";
import type {
  AcknowledgeShortageInput,
  ApproveShortageInput,
  AssignDiscrepancyInput,
  AssignResponsibilityInput,
  CreateDiscrepancyInput,
  RecordRecoveryInput,
  ResolveDiscrepancyInput,
  WriteOffShortageInput,
} from "@bit-bladi/validation";

function requestContext(req: Request) {
  return { ip: req.ip, userAgent: req.headers["user-agent"] };
}

export async function listHandler(req: Request, res: Response) {
  const status = req.query.status === "OPEN" || req.query.status === "RESOLVED" ? req.query.status : undefined;
  const waiterId = typeof req.query.waiterId === "string" ? req.query.waiterId : undefined;
  const shiftId = typeof req.query.shiftId === "string" ? req.query.shiftId : undefined;
  const accountability = (DISCREPANCY_ACCOUNTABILITY as readonly string[]).includes(String(req.query.accountability))
    ? (req.query.accountability as DiscrepancyAccountability)
    : undefined;
  const stage = (SHORTAGE_STAGES as readonly string[]).includes(String(req.query.stage))
    ? (req.query.stage as ShortageStage)
    : undefined;
  res.json({ data: await discrepancyService.list({ status, waiterId, shiftId, accountability, stage }) });
}

/**
 * A staff member's own accountability list — as waiter or as cashier.
 * Scoped to the caller rather than taking an id, so nobody can ever read
 * another person's record.
 */
export async function listMineHandler(req: Request, res: Response) {
  res.json({ data: await discrepancyService.listForUser(req.user!.id) });
}

export async function createHandler(req: Request, res: Response) {
  const created = await discrepancyService.createForBill(
    req.body as CreateDiscrepancyInput,
    req.user!,
    requestContext(req)
  );
  res.status(201).json({ data: created });
}

export async function assignHandler(req: Request, res: Response) {
  const assigned = await discrepancyService.assign(
    req.params.id!,
    req.body as AssignDiscrepancyInput,
    req.user!,
    requestContext(req)
  );
  res.json({ data: assigned });
}

export async function reviewHandler(req: Request, res: Response) {
  const reviewed = await discrepancyService.review(req.params.id!, req.user!, requestContext(req));
  res.json({ data: reviewed });
}

export async function assignResponsibilityHandler(req: Request, res: Response) {
  const assigned = await discrepancyService.assignResponsibility(
    req.params.id!,
    req.body as AssignResponsibilityInput,
    req.user!,
    requestContext(req)
  );
  res.json({ data: assigned });
}

/**
 * Signing for a share. The service decides whether the caller may sign for
 * the person named in the body — their own share always, someone else's
 * only as a manager recording the returned paper form.
 */
export async function acknowledgeHandler(req: Request, res: Response) {
  const acknowledged = await discrepancyService.acknowledge(
    req.params.id!,
    req.body as AcknowledgeShortageInput,
    req.user!,
    requestContext(req)
  );
  res.json({ data: acknowledged });
}

export async function approveHandler(req: Request, res: Response) {
  const posted = await discrepancyService.approve(
    req.params.id!,
    req.body as ApproveShortageInput,
    req.user!,
    requestContext(req)
  );
  res.json({ data: posted });
}

/** One shortage with its ledger and both outstanding balances. */
export async function getOneHandler(req: Request, res: Response) {
  res.json({ data: await discrepancyService.getWithLedger(req.params.id!, req.user!.id) });
}

export async function recordRecoveryHandler(req: Request, res: Response) {
  const updated = await discrepancyService.recordRecovery(
    req.params.id!,
    req.body as RecordRecoveryInput,
    req.user!,
    requestContext(req)
  );
  res.status(201).json({ data: updated });
}

export async function writeOffHandler(req: Request, res: Response) {
  const updated = await discrepancyService.writeOff(
    req.params.id!,
    req.body as WriteOffShortageInput,
    req.user!,
    requestContext(req)
  );
  res.status(201).json({ data: updated });
}

/**
 * Prints the accountability form. Reports an honest failure rather than
 * pretending, exactly like the KOT and receipt print paths.
 */
export async function printFormHandler(req: Request, res: Response) {
  const result = await discrepancyService.printAccountabilityForm(req.params.id!, req.user!, requestContext(req));
  res.json({ data: result });
}

export async function resolveHandler(req: Request, res: Response) {
  const resolved = await discrepancyService.resolve(
    req.params.id!,
    req.body as ResolveDiscrepancyInput,
    req.user!,
    requestContext(req)
  );
  res.json({ data: resolved });
}
