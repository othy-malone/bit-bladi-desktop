import { AppError } from "../lib/AppError.js";
import { recordAuditLog } from "./auditService.js";
import { printKitchenTicket } from "../printing/PrinterService.js";
import * as kitchenOrderRepository from "../repositories/kitchenOrderRepository.js";
import { toKitchenOrderDto } from "./mappers.js";
import type { RequestContext } from "./authService.js";

/** The kitchen has no screen (§7) — this is the waiter's retry action for a KOT that failed to print. */
export async function retryPrint(id: string, actorId: string, ctx: RequestContext) {
  const kitchenOrder = await kitchenOrderRepository.findKitchenOrderById(id);
  if (!kitchenOrder) {
    throw AppError.notFound("Kitchen order not found");
  }

  const result = await printKitchenTicket({
    orderNumber: kitchenOrder.order.orderNumber,
    tableNumber: kitchenOrder.order.tableSession.table.number,
    waiterName: kitchenOrder.order.waiter.name,
    createdAt: kitchenOrder.order.createdAt,
    kitchenNote: kitchenOrder.order.notes,
    items: kitchenOrder.order.items.map((item) => ({
      name: item.nameSnapshot,
      quantity: item.quantity,
      price: item.priceSnapshot.toString(),
      notes: item.notes,
    })),
  });

  const updated = await kitchenOrderRepository.updatePrintStatus(
    id,
    result.success
      ? { printedAt: new Date(), printFailedAt: null, printFailReason: null }
      : { printFailedAt: new Date(), printFailReason: result.reason ?? "Unknown printer error" }
  );

  // This endpoint only ever runs as a manual retry (the initial print
  // happens inline in orderService.createAndSendOrder) — so a success here
  // is always a reprint, distinct from the original KOT_PRINTED audit entry.
  await recordAuditLog({
    userId: actorId,
    action: result.success ? "KOT_REPRINTED" : "KOT_PRINT_FAILED",
    entityType: "KitchenOrder",
    entityId: id,
    newValue: result.success ? undefined : { reason: result.reason },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  return toKitchenOrderDto(updated);
}
