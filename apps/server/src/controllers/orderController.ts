import type { Request, Response } from "express";
import * as orderService from "../services/orderService.js";
import { AppError } from "../lib/AppError.js";
import type { CreateOrderInput } from "@bit-bladi/validation";

function requestContext(req: Request) {
  return { ip: req.ip, userAgent: req.headers["user-agent"] };
}

export async function createOrderHandler(req: Request, res: Response) {
  const input = req.body as CreateOrderInput;
  const result = await orderService.createAndSendOrder(input, req.user!.id, requestContext(req));
  res.status(201).json({ data: result });
}

export async function getOrderHandler(req: Request, res: Response) {
  const order = await orderService.getOrder(req.params.id!);
  res.json({ data: order });
}

export async function searchOrderHandler(req: Request, res: Response) {
  const raw = req.query.orderNumber;
  const orderNumber = Number(raw);
  if (!raw || !Number.isInteger(orderNumber) || orderNumber <= 0) {
    throw AppError.badRequest("A valid orderNumber query parameter is required");
  }
  const result = await orderService.findOrderByNumber(orderNumber);
  res.json({ data: result });
}
