import type { Request, Response } from "express";
import * as printerService from "../services/printerService.js";
import type { CreatePrinterInput, UpdatePrinterInput } from "@bit-bladi/validation";

function requestContext(req: Request) {
  return { ip: req.ip, userAgent: req.headers["user-agent"] };
}

export async function listPrintersHandler(_req: Request, res: Response) {
  res.json({ data: await printerService.listPrinters() });
}

export async function createPrinterHandler(req: Request, res: Response) {
  const printer = await printerService.createPrinter(
    req.body as CreatePrinterInput,
    req.user!.id,
    requestContext(req)
  );
  res.status(201).json({ data: printer });
}

export async function updatePrinterHandler(req: Request, res: Response) {
  const printer = await printerService.updatePrinter(
    req.params.id!,
    req.body as UpdatePrinterInput,
    req.user!.id,
    requestContext(req)
  );
  res.json({ data: printer });
}
