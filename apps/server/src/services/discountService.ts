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
  const { discount, previousTotal, newTotal } = await prisma.$transaction(async (tx) => {
    const current = await tx.order.findUnique({ where: { id: orderId } });
    if (!current) {
      throw AppError.notFound("Order not found");
    }
    if (NON_DISCOUNTABLE_STATUSES.includes(current.status)) {
      throw AppError.conflict(`Cannot discount an order that is already ${current.status.toLowerCase()}`);
    }

    const subtotal = Number(current.subtotal);
    const taxTotal = Number(current.taxTotal);
    const discountAmount = calculateDiscountAmount(input.type, input.value, subtotal);

    // Atomic increment (same pattern as the Counter-based sequence
    // numbers elsewhere in this codebase) so two concurrent discounts on
    // the same order can never clobber each other's effect on
    // discountTotal — the database does the addition, not a
    // read-then-write in application code. discountTotal is then capped
    // at subtotal+tax so cumulative discounts can never exceed what's
    // actually owed (the customer-facing `total` was already floored at
    // 0 before this fix, but discountTotal itself wasn't capped, which
    // corrupted discount-total reporting).
    const incremented = await tx.order.update({
      where: { id: orderId },
      data: { discountTotal: { increment: discountAmount } },
    });
    const cappedDiscountTotal = Math.min(subtotal + taxTotal, Number(incremented.discountTotal));
    const newTotal = Math.max(0, subtotal + taxTotal - cappedDiscountTotal);

    await tx.order.update({
      where: { id: orderId },
      data: { discountTotal: cappedDiscountTotal, total: newTotal },
    });

    const discount = await tx.discount.create({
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

    return { discount, previousTotal: current.total.toString(), newTotal };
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
    oldValue: { total: previousTotal },
    newValue: { type: input.type, value: input.value, newTotal: newTotal.toString() },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  return toDiscountDto(discount);
}
