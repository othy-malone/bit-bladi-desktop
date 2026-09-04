import { describe, expect, it } from "vitest";
import { calculatePaymentSplit, isFullyPaid } from "../../src/domain/paymentMath.js";

describe("calculatePaymentSplit", () => {
  it("applies the full tendered amount when it doesn't exceed the balance", () => {
    expect(calculatePaymentSplit(400, 900)).toEqual({ applied: 400, change: 0 });
  });

  it("caps the applied amount at the balance and reports the rest as change", () => {
    expect(calculatePaymentSplit(1000, 760)).toEqual({ applied: 760, change: 240 });
  });

  it("applies the exact amount with zero change when it matches the balance", () => {
    expect(calculatePaymentSplit(500, 500)).toEqual({ applied: 500, change: 0 });
  });
});

describe("isFullyPaid", () => {
  it("is true once paid-so-far plus this payment reaches the total", () => {
    expect(isFullyPaid(400, 500, 900)).toBe(true);
  });

  it("is false when a balance remains", () => {
    expect(isFullyPaid(0, 400, 900)).toBe(false);
  });

  it("is true when it exceeds the total (overpayment)", () => {
    expect(isFullyPaid(0, 1000, 900)).toBe(true);
  });
});
