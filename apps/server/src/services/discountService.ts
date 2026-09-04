import { prisma } from "../lib/prisma.js";
import { AppError } from "../lib/AppError.js";
import { recordAuditLog } from "./auditService.js";
import { findOpenBillIdForOrder, recomputeBillTotal } from "./billService.js";
import { calculateDiscountAmount } from "../domain/discountMath.js";
import { toDiscountDto } from "./mappers.js";
import type { ApplyDiscountInput } from "@bit-bladi/validation";
import type { RequestContext } from "./authService.js";

const NON_DISCOUNTABLE_STATUSES = ["PAID", "CANCELLED", "VOIDED"];

/** §18: only a manager/owner can apply a discount, and it's always logged with who/why. */
export async function applyDiscount(
  orderId: string,
  input: ApplyDiscountInput,
  managerId: string,
  ctx: RequestContext
) {
  const order = await prisma.order.findUnique({ where: { id: orderId } });
  if (!order) {
    throw AppError.notFound("Order not found");
  }
  if (NON_DISCOUNTABLE_STATUSES.includes(order.status)) {
    throw AppError.conflict(`Cannot discount an order that is already ${order.status.toLowerCase()}`);
  }

  const subtotal = Number(order.subtotal);
  const discountAmount = calculateDiscountAmount(input.type, input.value, subtotal);
  const newDiscountTotal = Number(order.discountTotal) + discountAmount;
  const newTotal = Math.max(0, subtotal + Number(order.taxTotal) - newDiscountTotal);

  const discount = await prisma.discount.create({
    data: {
      orderId,
      type: input.type,
      value: input.value,
      reason: input.reason,
      appliedById: managerId,
      approvedById: managerId,
    },
    include: { appliedBy: true },
  });

  await prisma.order.update({
    where: { id: orderId },
    data: { discountTotal: newDiscountTotal, total: newTotal },
  });

  const billId = await findOpenBillIdForOrder(orderId);
  if (billId) {
    await recomputeBillTotal(billId);
  }

  await recordAuditLog({
    userId: managerId,
    action: "DISCOUNT_APPLIED",
    entityType: "Order",
    entityId: orderId,
    oldValue: { total: order.total.toString() },
    newValue: { type: input.type, value: input.value, newTotal: newTotal.toString() },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  return toDiscountDto(discount);
}
