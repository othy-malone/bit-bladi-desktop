import type { Request, Response } from "express";
import * as businessDayService from "../services/businessDayService.js";
import { streamBusinessDayPdf } from "../printing/BusinessDayPdf.js";

function requestContext(req: Request) {
  return { ip: req.ip, userAgent: req.headers["user-agent"] };
}

export async function getCurrentHandler(_req: Request, res: Response) {
  const day = await businessDayService.getCurrent();
  res.json({ data: day });
}

export async function getPdfHandler(req: Request, res: Response) {
  const day = await businessDayService.getById(req.params.id!);
  streamBusinessDayPdf(res, day);
}

export async function openHandler(req: Request, res: Response) {
  const day = await businessDayService.open(req.user!.id, requestContext(req));
  res.status(201).json({ data: day });
}

export async function closeHandler(req: Request, res: Response) {
  const day = await businessDayService.close(req.user!.id, requestContext(req));
  res.json({ data: day });
}
