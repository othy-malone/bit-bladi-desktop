import { describe, expect, it } from "vitest";
import { pinPolicyError, pinWeakness } from "@bit-bladi/validation";
import { failureDelayMs, lockoutMessage } from "../../src/lib/loginProtection.js";

describe("PIN policy (production hardening C2)", () => {
  it.each([
    "0000", "1111", "9999", // same digit
    "1234", "4567", "7890", "9876", "3210", // straight runs
    "1212", "4545", "123123", "121212", // repeating patterns
    "1122", "2233", "112233", // doubled digits
    "1221", "123321", // reads the same backwards
    "1990", "2024", "2031", // years
    "2580", "1357", "147258", "159753", // keypad lines and common picks
    "123456", "654321", "111111",
  ])("refuses %s", (pin) => {
    expect(pinWeakness(pin)).not.toBeNull();
    expect(pinPolicyError(pin, "WAITER")).not.toBeNull();
  });

  it.each(["4862", "3790", "9817", "1101", "2401", "5093"])("accepts %s for staff", (pin) => {
    expect(pinPolicyError(pin, "WAITER")).toBeNull();
    expect(pinPolicyError(pin, "CASHIER")).toBeNull();
  });

  it("requires 6 digits for owners and managers", () => {
    expect(pinPolicyError("4862", "MANAGER")).toMatch(/6-digit/);
    expect(pinPolicyError("4862", "OWNER")).toMatch(/6-digit/);
    expect(pinPolicyError("418263", "OWNER")).toBeNull();
    expect(pinPolicyError("527194", "MANAGER")).toBeNull();
  });

  it.each(["123", "1234567", "12a4", ""])("refuses the malformed PIN %j", (pin) => {
    expect(pinPolicyError(pin, "WAITER")).toMatch(/4 to 6 digits/);
  });

  it("never repeats the PIN in its explanation", () => {
    for (const pin of ["1234", "0000", "2024", "2580", "123456", "1122"]) {
      expect(pinPolicyError(pin, "CASHIER")).not.toContain(pin);
    }
  });
});

describe("wrong-PIN slow-down (production hardening M3)", () => {
  it("lets the first few mistakes through at full speed, then waits longer each time, up to 8 s", () => {
    expect([1, 2, 3].map(failureDelayMs)).toEqual([0, 0, 0]);
    expect(failureDelayMs(4)).toBe(1000);
    expect(failureDelayMs(5)).toBe(2000);
    expect(failureDelayMs(6)).toBe(4000);
    expect(failureDelayMs(7)).toBe(8000);
    expect(failureDelayMs(30)).toBe(8000);
  });

  it("tells staff how long sign-in is paused, and that it reopens by itself", () => {
    expect(lockoutMessage(600)).toMatch(/paused for 10 minutes/);
    expect(lockoutMessage(30)).toMatch(/paused for 1 minute,/);
    expect(lockoutMessage(600)).toMatch(/opens again by itself/);
  });
});
