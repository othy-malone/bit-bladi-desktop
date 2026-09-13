import { describe, expect, it } from "vitest";
import {
  buildAccountabilityDocument,
  documentToTicketLines,
  type AccountabilityDocumentInput,
  type DocumentBranding,
} from "../../src/printing/documents.js";

const branding: DocumentBranding = {
  name: "Bit Bladi",
  phone: "0700000000",
  address: "Juba",
  kotShowLogo: true,
  priceMode: "LINE_TOTAL",
};

/** The worked example from the brief: bill #63, table T01, KES 2,500 never paid. */
const base: AccountabilityDocumentInput = {
  billNumber: 63,
  tableNumber: "T01",
  originalAt: new Date("2026-09-12T19:30:00Z"),
  printedAt: new Date("2026-09-13T09:00:00Z"),
  waiterName: "Adeng",
  cashierName: "Sarah",
  expected: 2500,
  actual: 0,
  shortage: 2500,
  reason: "Customer left without paying",
  reviewedByName: "Akon Wol",
  postedByName: null,
  responsible: [],
  unassigned: 2500,
  staffRecovered: 0,
  customerRecovered: 0,
  writtenOff: 0,
  outstanding: 2500,
  status: "AWAITING RESPONSIBILITY",
};

const render = (input: AccountabilityDocumentInput) =>
  documentToTicketLines(buildAccountabilityDocument(input, branding))
    .map((line) => line.text ?? "")
    .join("\n");

describe("the shortage / accountability form", () => {
  it("is its own document kind, not a bill", () => {
    const doc = buildAccountabilityDocument(base, branding);
    expect(doc.kind).toBe("ACCOUNTABILITY");
    // Says plainly what it is not, so it can never be handed to a customer
    // by mistake.
    expect(render(base)).toContain("Internal record — not a customer bill.");
  });

  it("carries everything the brief asks a signed form to show", () => {
    const text = render(base);
    for (const expected of [
      "SHORTAGE / ACCOUNTABILITY FORM",
      "Bit Bladi",
      "B63",
      "T01",
      "Adeng",
      "Sarah",
      "Expected",
      "Actually received",
      "SHORTAGE",
      "Customer left without paying",
      "Akon Wol",
      "AWAITING RESPONSIBILITY",
      "Manager approval",
    ]) {
      expect(text).toContain(expected);
    }
  });

  it("keeps the original trading date and the printing date apart", () => {
    const text = render(base);
    // The night the bill was run up...
    expect(text).toContain("Original date:");
    expect(text).toMatch(/Original date:.*12\/09\/2026/);
    // ...and the day the form was printed, which is a different date and
    // must never overwrite it.
    expect(text).toMatch(/Form printed:.*13\/09\/2026/);
  });

  it("leaves a ruled line per person, because each signs for their own share", () => {
    const doc = buildAccountabilityDocument(
      {
        ...base,
        responsible: [
          { name: "Adeng", role: "WAITER", amount: 1500, signed: false },
          { name: "Sarah", role: "CASHIER", amount: 1000, signed: true },
        ],
        unassigned: 0,
        status: "AWAITING SIGNATURE",
      },
      branding
    );
    const signatures = doc.rows.filter((r) => r.kind === "signature");
    // Two people plus the manager's approval line.
    expect(signatures).toHaveLength(3);
    expect(signatures.map((s) => (s as { label: string }).label)).toEqual([
      "Adeng (WAITER)",
      "Sarah (CASHIER)",
      "Manager approval",
    ]);

    const text = render({
      ...base,
      responsible: [
        { name: "Adeng", role: "WAITER", amount: 1500, signed: false },
        { name: "Sarah", role: "CASHIER", amount: 1000, signed: true },
      ],
      unassigned: 0,
      status: "AWAITING SIGNATURE",
    });
    // Who has signed and who has not is on the paper itself.
    expect(text).toContain("WAITER — not yet signed");
    expect(text).toContain("CASHIER — signed");
  });

  it("says so plainly when nobody has been made responsible yet", () => {
    const text = render(base);
    expect(text).toContain("NOBODY HAS BEEN MADE RESPONSIBLE YET");
    // And still prints a line to sign, so it can be filled in by hand at
    // the meeting.
    expect(text).toContain("Responsible person");
  });

  it("shows an unassigned remainder rather than hiding it", () => {
    const text = render({
      ...base,
      responsible: [{ name: "Adeng", role: "WAITER", amount: 1500, signed: true }],
      unassigned: 1000,
      status: "AWAITING MANAGER APPROVAL",
    });
    expect(text).toContain("Not yet assigned:");
    expect(text).toContain("1,000");
  });

  it("breaks down what has come back, and from where", () => {
    const text = render({
      ...base,
      responsible: [{ name: "Adeng", role: "WAITER", amount: 2500, signed: true }],
      unassigned: 0,
      staffRecovered: 1000,
      customerRecovered: 500,
      writtenOff: 200,
      outstanding: 800,
      status: "PARTIALLY RECOVERED",
    });
    // The two sources stay visibly separate on the paper too.
    expect(text).toContain("Recovered from staff:");
    expect(text).toContain("Paid by customer:");
    expect(text).toContain("Written off:");
    expect(text).toMatch(/STILL OUTSTANDING:.*800/);
  });

  it("omits the recovery block entirely while nothing has come back", () => {
    const text = render(base);
    expect(text).not.toContain("Recovered from staff:");
    expect(text).not.toContain("Written off:");
    expect(text).toMatch(/STILL OUTSTANDING:.*2,500/);
  });

  it("copes with a shortage that has no bill behind it (a shift-wide variance)", () => {
    const text = render({ ...base, billNumber: null, tableNumber: null });
    expect(text).toContain("Bill #:");
    expect(text).toContain("—");
  });
});
