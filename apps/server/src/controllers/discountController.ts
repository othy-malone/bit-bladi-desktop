import type { Request, Response } from "express";
import * as discountService from "../services/discountService.js";
import type { ApplyDiscountInput } from "@bit-bladi/validation";

function requestContext(req: Request) {
  return { ip: req.ip, userAgent: req.headers["user-agent"] };
}

export async function applyDiscountHandler(req: Request, res: Response) {
  const dto = await discountService.applyDiscount(
    req.params.id!,
    req.body as ApplyDiscountInput,
    req.user!.id,
    requestContext(req)
  );
  res.status(201).json({ data: dto });
}
