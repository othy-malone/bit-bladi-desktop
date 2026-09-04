import type { Request, Response } from "express";
import * as kitchenService from "../services/kitchenService.js";

function requestContext(req: Request) {
  return { ip: req.ip, userAgent: req.headers["user-agent"] };
}

export async function retryPrintHandler(req: Request, res: Response) {
  const dto = await kitchenService.retryPrint(req.params.id!, req.user!.id, requestContext(req));
  res.json({ data: dto });
}
