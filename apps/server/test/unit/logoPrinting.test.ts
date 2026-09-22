import { describe, expect, it } from "vitest";
import {
  buildFormattedTicketPayload,
  rasterImageCommand,
  ticketLinesToPlainText,
} from "../../src/printing/escPosClient.js";
import { LOGO_TICKET_LINE } from "../../src/printing/logoTicket.js";
import { LOGO_RASTER_BASE64, LOGO_RASTER_HEIGHT, LOGO_RASTER_WIDTH_BYTES } from "../../src/printing/logoRaster.js";
import { buildShiftReportTicketLines } from "../../src/printing/PrinterService.js";
import type { ShiftReportDto } from "@bit-bladi/types";

const GS_V_0 = Buffer.from([0x1d, 0x76, 0x30, 0x00]);

describe("ESC/POS raster image (the printed logo)", () => {
  it("builds GS v 0 commands in bands, each with its own width/height header", () => {
    const bits = Buffer.alloc(2 * 300, 0xff); // 2 bytes wide × 300 rows
    const cmd = rasterImageCommand(2, 300, bits, 128);
    // 300 rows → bands of 128 + 128 + 44.
    expect(cmd.length).toBe(3 * 8 + bits.length);
    expect(cmd.subarray(0, 8)).toEqual(Buffer.from([0x1d, 0x76, 0x30, 0x00, 2, 0, 128, 0]));
    expect(cmd.subarray(8 + 256, 8 + 256 + 8)).toEqual(Buffer.from([0x1d, 0x76, 0x30, 0x00, 2, 0, 128, 0]));
    expect(cmd.subarray(2 * (8 + 256), 2 * (8 + 256) + 8)).toEqual(Buffer.from([0x1d, 0x76, 0x30, 0x00, 2, 0, 44, 0]));
  });

  it("refuses a bitmap whose size doesn't match its dimensions", () => {
    expect(() => rasterImageCommand(2, 3, Buffer.alloc(5))).toThrow();
  });

  it("the committed logo is a full 80 mm-wide row (576 dots), centred, and actually has ink", () => {
    const bits = Buffer.from(LOGO_RASTER_BASE64, "base64");
    expect(LOGO_RASTER_WIDTH_BYTES).toBe(72); // 576 dots
    expect(bits.length).toBe(LOGO_RASTER_WIDTH_BYTES * LOGO_RASTER_HEIGHT);
    expect(bits.some((b) => b !== 0)).toBe(true);
    // Centred: the outer margins on both sides are blank in every row.
    for (let row = 0; row < LOGO_RASTER_HEIGHT; row++) {
      const r = bits.subarray(row * 72, row * 72 + 72);
      expect(r.subarray(0, 16).every((b) => b === 0)).toBe(true);
      expect(r.subarray(56).every((b) => b === 0)).toBe(true);
    }
  });

  it("a logo line prints the picture (not its label) and logs as a placeholder", () => {
    const payload = buildFormattedTicketPayload([LOGO_TICKET_LINE, { text: "BIT BLADI", align: "center" }]);
    expect(payload.includes(GS_V_0)).toBe(true);
    expect(payload.includes(Buffer.from("[BIT BLADI logo]"))).toBe(false);
    expect(payload.indexOf(GS_V_0)).toBeLessThan(payload.indexOf(Buffer.from("BIT BLADI")));
    expect(ticketLinesToPlainText([LOGO_TICKET_LINE, { text: "X" }])).toBe("[BIT BLADI logo]\nX");
  });

  it("the printed shift report starts with the logo", () => {
    const report = {
      shift: {
        id: "s1", shiftNumber: 7, cashierId: "c1", cashierName: "Nyibol", status: "CLOSED",
        openedAt: new Date().toISOString(), openingCash: "1000", closedAt: new Date().toISOString(),
        cashCounted: "3000", cashDifference: "0", closedByName: "Nyibol", isOverride: false,
        overrideReason: null, overrideByName: null, overrideAt: null, reportPrintedAt: null, reportPrintFailedAt: null,
      },
      status: "BALANCED", cashSales: "2000.00", mpesaPaybill: "0.00", mpesaSendMoney: "0.00", mpesaPochi: "0.00",
      mpesaOnline: "0.00", cardSales: "0.00", totalSales: "2000.00", paidOrders: 2, cancelledOrders: 0, discountsTotal: "0.00",
      pendingBillsCount: 0, reconciliation: [], refundsTotal: "0.00", openDiscrepanciesCount: 0,
    } as ShiftReportDto;
    const lines = buildShiftReportTicketLines(report);
    expect(lines[0]).toBe(LOGO_TICKET_LINE);
    expect(buildFormattedTicketPayload(lines).includes(GS_V_0)).toBe(true);
    expect(ticketLinesToPlainText(lines)).toContain("FINAL SHIFT REPORT");
  });
});
