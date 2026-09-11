import { EventEmitter } from "node:events";
import net from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildFormattedTicketPayload,
  buildTicketPayload,
  sendToNetworkPrinter,
  ticketLinesToPlainText,
} from "../../src/printing/escPosClient.js";
import type { TicketLine } from "../../src/printing/escPosClient.js";

describe("buildTicketPayload", () => {
  it("wraps the ticket text in ESC/POS init, feed, and cut bytes", () => {
    const payload = buildTicketPayload("HELLO");
    // ESC @ (init)
    expect(payload[0]).toBe(0x1b);
    expect(payload[1]).toBe(0x40);
    // The ticket text itself, right after init.
    expect(payload.subarray(2, 2 + Buffer.byteLength("HELLO")).toString("utf-8")).toBe("HELLO");
    // Ends with GS V 1 (partial cut).
    expect(payload.subarray(-3)).toEqual(Buffer.from([0x1d, 0x56, 0x01]));
  });

  it("encodes non-ASCII text as UTF-8 rather than dropping/mangling it", () => {
    const payload = buildTicketPayload("بت بلدي");
    const expectedBytes = Buffer.from("بت بلدي", "utf-8");
    expect(payload.subarray(2, 2 + expectedBytes.length)).toEqual(expectedBytes);
  });
});

describe("buildFormattedTicketPayload", () => {
  it("emits real ESC/POS bold/center/double-size commands around styled lines, not just plain text", () => {
    const lines: TicketLine[] = [
      { text: "BIT BLADI", align: "center", bold: true, doubleSize: true },
      { text: "plain line" },
      { blank: true },
      { text: "1 x  BEEF", bold: true },
    ];
    const payload = buildFormattedTicketPayload(lines);
    const asText = payload.toString("latin1"); // preserves raw byte values 1:1 for a substring search

    // ESC a 1 (center) then ESC E 1 (bold) then GS ! 0x11 (double) precede "BIT BLADI".
    const bitBladiPos = asText.indexOf("BIT BLADI");
    expect(bitBladiPos).toBeGreaterThan(0);
    const before = payload.subarray(0, bitBladiPos);
    expect(before.includes(Buffer.from([0x1b, 0x61, 0x01]))).toBe(true); // ESC a 1
    expect(before.includes(Buffer.from([0x1b, 0x45, 0x01]))).toBe(true); // ESC E 1
    expect(before.includes(Buffer.from([0x1d, 0x21, 0x11]))).toBe(true); // GS ! 0x11

    // The next (plain, non-bold, left-aligned) line must turn bold/center/size back off.
    const plainPos = asText.indexOf("plain line");
    const between = payload.subarray(bitBladiPos, plainPos);
    expect(between.includes(Buffer.from([0x1b, 0x61, 0x00]))).toBe(true); // ESC a 0
    expect(between.includes(Buffer.from([0x1b, 0x45, 0x00]))).toBe(true); // ESC E 0
    expect(between.includes(Buffer.from([0x1d, 0x21, 0x00]))).toBe(true); // GS ! 0

    // A blank line is just a bare newline, no style bytes -- the region
    // right after "plain line" starts with exactly two newlines (end of
    // that line + the blank line's own) before bold turns back on for "BEEF".
    const blankStart = plainPos + Buffer.byteLength("plain line");
    expect(payload.subarray(blankStart, blankStart + 2).toString("utf-8")).toBe("\n\n");
  });

  it("resets bold/size/align to defaults before the final feed+cut, so the next job never inherits this ticket's styling", () => {
    const payload = buildFormattedTicketPayload([{ text: "X", align: "center", bold: true, doubleSize: true }]);
    // Everything after the styled "X" line, up to the trailing feed+cut.
    const tail = payload.subarray(payload.indexOf("X".charCodeAt(0)) + 1, -6);
    expect(tail.includes(Buffer.from([0x1b, 0x45, 0x00]))).toBe(true); // ESC E 0 (bold off)
    expect(tail.includes(Buffer.from([0x1d, 0x21, 0x00]))).toBe(true); // GS ! 0 (size normal)
    expect(tail.includes(Buffer.from([0x1b, 0x61, 0x00]))).toBe(true); // ESC a 0 (align left)
    expect(payload.subarray(-3)).toEqual(Buffer.from([0x1d, 0x56, 0x01])); // still ends in partial cut
  });

  it("ticketLinesToPlainText flattens to plain text for logging, ignoring style flags", () => {
    const text = ticketLinesToPlainText([
      { text: "BIT BLADI", align: "center", bold: true },
      { blank: true },
      { text: "TABLE T01" },
    ]);
    expect(text).toBe("BIT BLADI\n\nTABLE T01");
  });
});

describe("sendToNetworkPrinter", () => {
  let server: net.Server | undefined;

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = undefined;
    }
  });

  function listen(handler: (socket: net.Socket) => void): Promise<{ port: number }> {
    return new Promise((resolve) => {
      server = net.createServer(handler);
      server.listen(0, "127.0.0.1", () => {
        const address = server!.address();
        if (address === null || typeof address === "string") throw new Error("expected an AddressInfo");
        resolve({ port: address.port });
      });
    });
  }

  it("sends the exact ticket bytes to a real TCP listener and reports success", async () => {
    const received: Buffer[] = [];
    const { port } = await listen((socket) => {
      socket.on("data", (chunk) => received.push(chunk));
    });

    const payload = buildTicketPayload("KOT #1\nTABLE: T01\n");
    const result = await sendToNetworkPrinter("127.0.0.1", port, payload);

    expect(result).toEqual({ success: true });
    // Give the server a beat to finish receiving before asserting on it.
    await new Promise((r) => setTimeout(r, 50));
    expect(Buffer.concat(received)).toEqual(payload);
  });

  it("reports failure honestly when nothing is listening on that port (no fake success)", async () => {
    const { port } = await listen(() => {});
    // Close it immediately so the port is real but nothing accepts — the
    // classic "wrong IP/port typed into the printer settings" case.
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = undefined;

    const result = await sendToNetworkPrinter("127.0.0.1", port, buildTicketPayload("test"), 2000);

    expect(result.success).toBe(false);
    expect(result.reason).toBeTruthy();
  });

  it("times out rather than hanging forever when the printer never answers", async () => {
    // A socket that never connects stands in for a wrong/unreachable
    // printer IP. (This test used to dial a TEST-NET address, which made it
    // depend on the machine's network — some networks answer it — and it
    // failed about half the time. Production hardening L3.)
    class NeverConnects extends EventEmitter {
      connect() {
        return this;
      }
      write() {
        return true;
      }
      end() {
        return this;
      }
      destroy() {
        return this;
      }
    }
    const start = Date.now();
    const result = await sendToNetworkPrinter(
      "printer.invalid",
      9100,
      buildTicketPayload("test"),
      300,
      () => new NeverConnects() as unknown as net.Socket
    );
    const elapsed = Date.now() - start;

    expect(result.success).toBe(false);
    expect(result.reason).toMatch(/Timed out/);
    expect(elapsed).toBeGreaterThanOrEqual(250);
    expect(elapsed).toBeLessThan(2000);
  });
});
