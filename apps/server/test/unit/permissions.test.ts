import { describe, expect, it } from "vitest";
import { assertCanTargetRole } from "../../src/services/userService.js";
import { AppError } from "../../src/lib/AppError.js";

describe("assertCanTargetRole", () => {
  it("blocks a MANAGER from targeting an OWNER account", () => {
    expect(() => assertCanTargetRole("MANAGER", "OWNER")).toThrow(AppError);
  });

  it("allows a MANAGER to target any non-OWNER role", () => {
    for (const role of ["MANAGER", "CASHIER", "WAITER", "KITCHEN"] as const) {
      expect(() => assertCanTargetRole("MANAGER", role)).not.toThrow();
    }
  });

  it("allows an OWNER to target any role, including OWNER", () => {
    for (const role of ["OWNER", "MANAGER", "CASHIER", "WAITER", "KITCHEN"] as const) {
      expect(() => assertCanTargetRole("OWNER", role)).not.toThrow();
    }
  });
});
