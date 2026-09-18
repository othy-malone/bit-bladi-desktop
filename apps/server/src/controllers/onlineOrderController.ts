import type { Request, Response } from "express";
import * as onlineOrderService from "../services/onlineOrderService.js";
import * as tableService from "../services/tableService.js";
import type { OnlineOrderDetailsInput } from "@bit-bladi/validation";

function requestContext(req: Request) {
  return { ip: req.ip, userAgent: req.headers["user-agent"] };
}

export async function listOnlineOrdersHandler(_req: Request, res: Response) {
  res.json({ data: await onlineOrderService.listOpenOnlineOrders() });
}

export async function getOnlineOrderHandler(req: Request, res: Response) {
  res.json({ data: await onlineOrderService.getOnlineOrder(req.params.sessionId!) });
}

export async function updateOnlineOrderHandler(req: Request, res: Response) {
  const order = await onlineOrderService.updateOnlineOrderDetails(
    req.params.sessionId!,
    req.body as OnlineOrderDetailsInput,
    req.user!.id,
    requestContext(req)
  );
  res.json({ data: order });
}

/**
 * The waiter's pre-payment bill for one online order — the same audited
 * action as a table's Print Bill, addressed by session. It answers with the
 * refreshed order rather than a table, so the screen that called it can
 * re-render from the response exactly as the table screen does.
 */
export async function printOnlineOrderBillHandler(req: Request, res: Response) {
  const { reprint, reason } = req.body as { reprint?: boolean; reason?: string };
  const sessionId = req.params.sessionId!;
  const result = await tableService.printBillForSession(
    sessionId,
    req.user!,
    Boolean(reprint),
    reason,
    requestContext(req)
  );
  res.json({ data: { ...result, onlineOrder: await onlineOrderService.getOnlineOrder(sessionId) } });
}
