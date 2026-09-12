import { describe, expect, it } from "vitest";
import {
  assertRecoveryFits,
  computeShortageBalance,
  remainingForPerson,
  stageAfterRecovery,
} from "../../src/domain/shortageBalance.js";

const staff = (amount: number, paidByUserId: string) => ({
  amount,
  source: "RESPONSIBLE_PERSON" as const,
  paidByUserId,
});
const customer = (amount: number) => ({ amount, source: "CUSTOMER" as const, paidByUserId: null });

describe("what is still owed on a shortage", () => {
  it("subtracts customer payments, staff recoveries and write-offs from the original", () => {
    const balance = computeShortageBalance(2500, [staff(1000, "adeng"), customer(400)], [{ amount: 100 }]);
    expect(balance).toEqual({
      shortage: 2500,
      staffRecovered: 1000,
      customerRecovered: 400,
      writtenOff: 100,
      outstanding: 1000,
    });
  });

  it("never reports a negative balance, however much has come back", () => {
    const balance = computeShortageBalance(1000, [staff(700, "adeng"), customer(900)], []);
    expect(balance.outstanding).toBe(0);
  });

  it("keeps thirds of an odd amount from leaving dust that blocks a final settlement", () => {
    const third = 1000 / 3; // 333.333…
    const balance = computeShortageBalance(1000, [staff(third, "a"), staff(third, "b"), staff(third, "c")], []);
    expect(balance.outstanding).toBe(0);
  });
});

describe("what one person still owes", () => {
  const shared = [
    { userId: "adeng", amount: 1500 },
    { userId: "sarah", amount: 1000 },
  ];

  it("takes a person's own payment off their own share and nobody else's", () => {
    const recoveries = [staff(500, "adeng")];
    expect(remainingForPerson("adeng", shared, recoveries, [])).toBe(1000);
    // The exact trap this guards: Adeng's 500 is not Sarah's.
    expect(remainingForPerson("sarah", shared, recoveries, [])).toBe(1000);
    expect(computeShortageBalance(2500, recoveries, []).outstanding).toBe(2000);
  });

  it("spreads a customer payment across everyone, in proportion to their shares", () => {
    // The customer pays the whole bill: nobody should still owe anything
    // for a bill that has now been paid.
    const paidInFull = [customer(2500)];
    expect(remainingForPerson("adeng", shared, paidInFull, [])).toBe(0);
    expect(remainingForPerson("sarah", shared, paidInFull, [])).toBe(0);

    // Half of it, pro rata: Adeng carries 60% of the debt, so 60% of the relief.
    const half = [customer(1250)];
    expect(remainingForPerson("adeng", shared, half, [])).toBe(750);
    expect(remainingForPerson("sarah", shared, half, [])).toBe(500);
  });

  it("spreads a write-off the same way, and never goes below zero", () => {
    expect(remainingForPerson("adeng", shared, [staff(1500, "adeng")], [{ amount: 1000 }])).toBe(0);
  });

  it("is zero for somebody who carries no share at all", () => {
    expect(remainingForPerson("nobody", shared, [], [])).toBe(0);
  });
});

describe("whether a recovery is allowed", () => {
  const shared = [
    { userId: "adeng", amount: 1500 },
    { userId: "sarah", amount: 1000 },
  ];
  const balance = (recoveries = [] as ReturnType<typeof staff>[], writeOffs = [] as { amount: number }[]) =>
    computeShortageBalance(2500, recoveries, writeOffs);

  it("allows a payment that fits", () => {
    expect(assertRecoveryFits(staff(500, "adeng"), balance(), shared, [], [])).toBeNull();
  });

  it("refuses more than is still outstanding overall — the double-collection guard", () => {
    const already = [customer(2500)];
    const problem = assertRecoveryFits(staff(500, "adeng"), balance(already as never), shared, already, []);
    expect(problem).toContain("already been recovered");
  });

  it("refuses more than that person owes, so one assignee can't pay into another's share", () => {
    const problem = assertRecoveryFits(staff(2000, "sarah"), balance(), shared, [], []);
    expect(problem).toContain("only owes KES 1000");
  });

  it("refuses a second payment from someone who has already paid in full", () => {
    const paid = [staff(1000, "sarah")];
    const problem = assertRecoveryFits(staff(100, "sarah"), balance(paid), shared, paid, []);
    expect(problem).toContain("already paid their whole share");
  });

  it("refuses zero and negative amounts", () => {
    for (const amount of [0, -100]) {
      expect(assertRecoveryFits(staff(amount, "adeng"), balance(), shared, [], [])).toContain("positive amount");
    }
  });

  it("accepts a final payment that is short by floating-point noise only", () => {
    const almost = [staff(2499.999999, "adeng")];
    expect(assertRecoveryFits(staff(0.001, "adeng"), balance(almost), shared, almost, [])).toBeNull();
  });
});

describe("which stage a posted shortage is in", () => {
  it("stays POSTED while nothing has come back", () => {
    expect(stageAfterRecovery(computeShortageBalance(2500, [], []))).toBe("POSTED");
  });

  it("is PARTIALLY_RECOVERED once some money is back but a balance remains", () => {
    expect(stageAfterRecovery(computeShortageBalance(2500, [staff(1000, "adeng")], []))).toBe("PARTIALLY_RECOVERED");
  });

  it("is RECOVERED when it is all back", () => {
    expect(stageAfterRecovery(computeShortageBalance(2500, [staff(2500, "adeng")], []))).toBe("RECOVERED");
    expect(stageAfterRecovery(computeShortageBalance(2500, [customer(2500)], []))).toBe("RECOVERED");
  });

  it("is WRITTEN_OFF when a write-off closed the gap, even after a partial recovery", () => {
    // "We accepted the loss" and "we got the money back" are different
    // outcomes and the distinction has to survive into reporting.
    expect(stageAfterRecovery(computeShortageBalance(2500, [staff(1000, "adeng")], [{ amount: 1500 }]))).toBe(
      "WRITTEN_OFF"
    );
    expect(stageAfterRecovery(computeShortageBalance(2500, [], [{ amount: 2500 }]))).toBe("WRITTEN_OFF");
  });
});
