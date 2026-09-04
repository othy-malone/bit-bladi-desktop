import { describe, expect, it } from "vitest";
import { calculateDiscountAmount } from "../../src/domain/discountMath.js";

describe("calculateDiscountAmount", () => {
  it("computes a percentage discount as a share of the subtotal", () => {
    expect(calculateDiscountAmount("PERCENTAGE", 10, 500)).toBe(50);
    expect(calculateDiscountAmount("PERCENTAGE", 100, 500)).toBe(500);
    expect(calculateDiscountAmount("PERCENTAGE", 0, 500)).toBe(0);
  });

  it("passes through a fixed discount below the subtotal", () => {
    expect(calculateDiscountAmount("FIXED", 50, 500)).toBe(50);
  });

  it("caps a fixed discount at the subtotal so a total can never go negative", () => {
    expect(calculateDiscountAmount("FIXED", 10_000, 500)).toBe(500);
  });

  it("handles a zero subtotal without error", () => {
    expect(calculateDiscountAmount("PERCENTAGE", 10, 0)).toBe(0);
    expect(calculateDiscountAmount("FIXED", 50, 0)).toBe(0);
  });
});
