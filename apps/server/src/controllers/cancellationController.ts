import type { Request, Response } from "express";
import * as cancellationService from "../services/cancellationService.js";
import type { RequestCancellationInput } from "@bit-bladi/validation";

function requestContext(req: Request) {
  return { ip: req.ip, userAgent: req.headers["user-agent"] };
}

export async function requestCancellationHandler(req: Request, res: Response) {
  const dto = await cancellationService.requestCancellation(
    req.params.id!,
    req.body as RequestCancellationInput,
    req.user!.id,
    requestContext(req)
  );
  res.status(201).json({ data: dto });
}

export async function listPendingHandler(_req: Request, res: Response) {
  const list = await cancellationService.listPending();
  res.json({ data: list });
}

export async function listAllHandler(_req: Request, res: Response) {
  const list = await cancellationService.listAll();
  res.json({ data: list });
}

export async function approveHandler(req: Request, res: Response) {
  const dto = await cancellationService.approve(req.params.id!, req.user!.id, requestContext(req));
  res.json({ data: dto });
}

export async function rejectHandler(req: Request, res: Response) {
  const dto = await cancellationService.reject(req.params.id!, req.user!.id, requestContext(req));
  res.json({ data: dto });
}
