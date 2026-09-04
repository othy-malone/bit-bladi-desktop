import type { DiscountType } from "@bit-bladi/types";

/**
 * Pure discount math (§18, §39). A percentage discount is a share of the
 * subtotal; a fixed discount is capped at the subtotal so a discount can
 * never push a bill negative.
 */
export function calculateDiscountAmount(type: DiscountType, value: number, subtotal: number): number {
  if (type === "PERCENTAGE") {
    return (subtotal * value) / 100;
  }
  return Math.min(value, subtotal);
}
