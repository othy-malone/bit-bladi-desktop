import { PassThrough } from "node:stream";
import type { Response } from "express";
import { describe, expect, it } from "vitest";
import { streamPreBillPdf } from "../../src/printing/PreBillPdf.js";

/**
 * A real PassThrough stream stands in for the Express Response — it's a
 * genuine Writable (supports .write/.end/.destroy and emits real 'finish'
 * and 'error' events), not a mock of what a stream does. Only `setHeader`
 * is faked on top, since that's the one Response-specific method this
 * module calls that a plain stream doesn't have.
 */
function fakeResponse(): Response & PassThrough {
  const stream = new PassThrough() as PassThrough & Response;
  stream.setHeader = () => stream;
  return stream;
}

const INPUT = {
  tableNumber: "T01",
  waiterName: "Test Waiter",
  printedAt: new Date(),
  lines: [{ name: "Test Item", quantity: 1, price: "500" }],
  total: "500",
};

describe("streamPreBillPdf", () => {
  it("resolves only once the response has actually finished writing, with real PDF bytes on it", async () => {
    const res = fakeResponse();
    const chunks: Buffer[] = [];
    res.on("data", (chunk) => chunks.push(chunk));

    await streamPreBillPdf(res, INPUT);

    const body = Buffer.concat(chunks);
    expect(body.subarray(0, 5).toString("latin1")).toBe("%PDF-");
  });

  it("rejects instead of hanging or silently swallowing the failure when the response stream errors mid-write", async () => {
    const res = fakeResponse();
    // Destroying the stream after some data has already flowed reproduces a
    // client disconnecting mid-download — exactly the case that was
    // previously fire-and-forget with no error handling at all (see this
    // function's doc comment).
    res.on("data", () => res.destroy(new Error("simulated client disconnect")));

    await expect(streamPreBillPdf(res, INPUT)).rejects.toThrow("simulated client disconnect");
  });
});
