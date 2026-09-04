import { describe, expect, it } from "vitest";
import { calculateSubtotal } from "../../src/domain/orderMath.js";

describe("calculateSubtotal", () => {
  it("sums price × quantity across items", () => {
    expect(
      calculateSubtotal([
        { price: 500, quantity: 2 },
        { price: 100, quantity: 1 },
      ])
    ).toBe(1100);
  });

  it("returns 0 for an empty cart", () => {
    expect(calculateSubtotal([])).toBe(0);
  });

  it("handles a single item", () => {
    expect(calculateSubtotal([{ price: 250, quantity: 3 }])).toBe(750);
  });
});
