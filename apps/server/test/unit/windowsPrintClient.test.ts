import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { buildTicketPayload } from "../../src/printing/escPosClient.js";
import { sendToWindowsPrinter } from "../../src/printing/windowsPrintClient.js";

const execFileAsync = promisify(execFile);

/**
 * Whatever this machine actually has installed — if it happens to be the
 * exact same dev machine a real Xprinter XP-80 is plugged into (true for
 * this project, 2026-09-07), that "real success" test genuinely prints a
 * short test ticket rather than just exercising the failure path. Machines
 * with no printers installed at all still get full coverage of the
 * platform-guard and honest-failure paths below.
 */
async function firstInstalledPrinterName(): Promise<string | null> {
  if (process.platform !== "win32") return null;
  try {
    const { stdout } = await execFileAsync("powershell.exe", [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "(Get-Printer | Select-Object -First 1 -ExpandProperty Name)",
    ]);
    const name = stdout.trim();
    return name.length > 0 ? name : null;
  } catch {
    return null;
  }
}

describe("sendToWindowsPrinter", () => {
  it("reports failure (not a crash) when run on a non-Windows platform", async () => {
    if (process.platform === "win32") return; // this specific check only applies off-Windows
    const result = await sendToWindowsPrinter("Anything", buildTicketPayload("test"));
    expect(result.success).toBe(false);
  });

  it("reports failure honestly for a printer name that doesn't exist on this machine", async () => {
    if (process.platform !== "win32") return;
    const result = await sendToWindowsPrinter(
      "Definitely Not A Real Printer 12345",
      buildTicketPayload("test"),
      10_000
    );
    expect(result.success).toBe(false);
    expect(result.reason).toBeTruthy();
  });

  it("actually sends real bytes to a real installed printer, when this machine has one", async () => {
    const printerName = await firstInstalledPrinterName();
    if (!printerName) return; // nothing installed on this machine to test against — not a failure

    const ticket = [
      "BIT BLADI — TEST PRINT",
      "This is an automated test from windowsPrintClient.test.ts.",
      `Printer: ${printerName}`,
      `Time: ${new Date().toLocaleString()}`,
    ].join("\n");

    const result = await sendToWindowsPrinter(printerName, buildTicketPayload(ticket), 15_000);
    expect(result.success).toBe(true);
  }, 20_000);
});
