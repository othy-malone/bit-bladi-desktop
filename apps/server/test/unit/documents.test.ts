import { describe, expect, it } from "vitest";
import {
  DOCUMENT_COLUMNS,
  buildBillDocument,
  buildKotDocument,
  buildReceiptDocument,
  documentToTicketLines,
  formatColumnLines,
  formatDocumentDate,
  formatDocumentTime,
  money,
  type DocumentBranding,
  type ReceiptDocumentInput,
} from "../../src/printing/documents.js";
import { buildFormattedTicketPayload, type TicketLine } from "../../src/printing/escPosClient.js";
import type { PrintDocumentDto } from "@bit-bladi/types";

const brand: DocumentBranding = { name: "Bit Bladi", phone: "0708775651", address: "", kotShowLogo: false, priceMode: "LINE_TOTAL" };
const at = new Date(2026, 8, 5, 14, 32);
const threeItems = [
  { name: "Chicken", quantity: 1, unitPrice: 500 },
  { name: "Chips", quantity: 1, unitPrice: 200 },
  { name: "Fresh Juice", quantity: 1, unitPrice: 200 },
];
const receiptInput: ReceiptDocumentInput = {
  receiptNumber: 1000457,
  tableNumber: "T01",
  waiterNames: ["Mary"],
  paidAt: at,
  lines: threeItems,
  subtotal: 900,
  discountTotal: 0,
  total: 900,
  methodLabel: "Cash",
  reference: null,
  amountTendered: 900,
  change: 0,
  amountPaid: 900,
};
const billInput = {
  billNumber: 1000321,
  tableNumber: "T01",
  waiterNames: ["Mary"],
  at,
  lines: threeItems,
  subtotal: 900,
  discountTotal: 0,
  total: 900,
  payments: [] as { methodLabel: string; reference: string | null; amountTendered: number; change: number }[],
  amountPaid: 0,
};
const kotInput = {
  orderNumber: 1000789,
  tableNumber: "T01",
  waiterName: "Mary",
  createdAt: at,
  items: [
    { name: "Chicken", quantity: 1, notes: null },
    { name: "Chips", quantity: 1, notes: null },
    { name: "Fresh Juice", quantity: 1, notes: null },
  ],
  kitchenNote: null,
};

const ticket = (doc: PrintDocumentDto): TicketLine[] => documentToTicketLines(doc);
const texts = (doc: PrintDocumentDto) => ticket(doc).map((l) => (l.blank ? "" : (l.text ?? "")));
const line = (doc: PrintDocumentDto, start: string) => ticket(doc).find((l) => l.text?.startsWith(start));
function expectPair(doc: PrintDocumentDto, label: string, value: string) {
  const found = line(doc, label);
  expect(found, `${label} line`).toBeDefined();
  expect(found!.text!.length).toBe(DOCUMENT_COLUMNS);
  expect(found!.text!.endsWith(` ${value}`), `${label} should end with ${value}: "${found!.text}"`).toBe(true);
}

describe("formatting", () => {
  it("uses two decimals with thousands separators, DD/MM/YYYY and 24-hour HH:MM", () => {
    expect(money(900)).toBe("900.00");
    expect(money(1500)).toBe("1,500.00");
    expect(money(0)).toBe("0.00");
    expect(formatDocumentDate(new Date(2026, 8, 5, 9, 7))).toBe("05/09/2026");
    expect(formatDocumentTime(new Date(2026, 8, 5, 9, 7))).toBe("09:07");
    expect(formatDocumentTime(new Date(2026, 8, 5, 14, 32))).toBe("14:32");
  });

  it("keeps Item / Qty / Price columns fixed, and wraps a long name inside its own column", () => {
    const [short] = formatColumnLines("Chicken", "1", "500.00");
    const [long, ...rest] = formatColumnLines("Grilled Whole Tilapia with Kisra, Salad and Chilli", "12", "22,200.00");
    for (const row of [short!, long!]) expect(row.length).toBe(DOCUMENT_COLUMNS);
    // Qty ends at the same column, prices end at the right edge.
    expect(short!.lastIndexOf("1") ).toBe(long!.indexOf("12") + 1);
    expect(short!.endsWith("500.00")).toBe(true);
    expect(long!.endsWith("22,200.00")).toBe(true);
    expect(rest.length).toBeGreaterThan(0);
    for (const cont of rest) {
      expect(cont.startsWith("  ")).toBe(true);
      expect(cont.length).toBeLessThanOrEqual(DOCUMENT_COLUMNS);
    }
  });
});

describe("RECEIPT", () => {
  const doc = buildReceiptDocument(receiptInput, brand);

  it("follows the reference layout top to bottom", () => {
    const t = texts(doc);
    expect(doc.kind).toBe("RECEIPT");
    expect(doc.number).toBe("R1000457");
    expect(doc.rows[0]).toEqual({ kind: "logo" });
    expect(t.slice(1, 5)).toEqual(["Bit Bladi", "Tel: 0708775651", "Waiter: Mary", "-".repeat(DOCUMENT_COLUMNS)]);
    expectPair(doc, "Table:", "T01");
    expectPair(doc, "Date:", "05/09/2026");
    expectPair(doc, "Time:", "14:32");
    expectPair(doc, "Receipt #:", "R1000457");
    expect(t.find((x) => x.startsWith("Item"))).toMatch(/^Item\s+Qty\s+Price$/);
    expect(t.find((x) => x.startsWith("Chicken"))).toMatch(/^Chicken\s+1\s+500\.00$/);
    expect(t.find((x) => x.startsWith("Fresh Juice"))).toMatch(/^Fresh Juice\s+1\s+200\.00$/);
    expectPair(doc, "Subtotal:", "900.00");
    expectPair(doc, "TOTAL:", "900.00");
    expect(line(doc, "TOTAL:")).toMatchObject({ bold: true, tall: true });
    expectPair(doc, "Payment:", "Cash");
    expectPair(doc, "Received:", "900.00");
    expectPair(doc, "Change:", "0.00");
    expect(t).toContain("THANK YOU");
    expect(t[t.length - 1]).toBe("Please Come Again");
    for (const x of t) expect(x.length).toBeLessThanOrEqual(DOCUMENT_COLUMNS);
  });

  it("price column: line total by default, unit price when the manager chooses it", () => {
    const three = buildReceiptDocument({ ...receiptInput, lines: [{ name: "Chicken", quantity: 3, unitPrice: 500 }], subtotal: 1500, total: 1500, amountTendered: 1500, amountPaid: 1500 }, brand);
    expect(texts(three).find((x) => x.startsWith("Chicken"))).toMatch(/\s3\s+1,500\.00$/);
    const unit = buildReceiptDocument({ ...receiptInput, lines: [{ name: "Chicken", quantity: 3, unitPrice: 500 }], subtotal: 1500, total: 1500 }, { ...brand, priceMode: "UNIT_PRICE" });
    expect(texts(unit).find((x) => x.startsWith("Chicken"))).toMatch(/\s3\s+500\.00$/);
    expectPair(unit, "TOTAL:", "1,500.00"); // the total is the bill's, whatever the column shows
  });

  it("cash with change, M-Pesa reference, discount, and a part payment show only real figures", () => {
    const change = buildReceiptDocument({ ...receiptInput, amountTendered: 1000, change: 100 }, brand);
    expectPair(change, "Received:", "1,000.00");
    expectPair(change, "Change:", "100.00");
    const mpesa = buildReceiptDocument({ ...receiptInput, methodLabel: "M-Pesa Paybill", reference: "QWE123RTY" }, brand);
    expectPair(mpesa, "Payment:", "M-Pesa Paybill");
    expectPair(mpesa, "Reference:", "QWE123RTY");
    const disc = buildReceiptDocument({ ...receiptInput, discountTotal: 100, total: 800 }, brand);
    expectPair(disc, "Discount:", "-100.00");
    expectPair(disc, "TOTAL:", "800.00");
    const part = buildReceiptDocument({ ...receiptInput, amountTendered: 500, amountPaid: 500 }, brand);
    expectPair(part, "Paid:", "500.00");
    expect(line(doc, "Paid:")).toBeUndefined();
  });

  it("leaves out the phone until a manager sets one, and lists every waiter who served the table", () => {
    const doc2 = buildReceiptDocument({ ...receiptInput, waiterNames: ["Mary", "Adeng"] }, { ...brand, phone: "" });
    const t = texts(doc2);
    expect(t.some((x) => x.startsWith("Tel:"))).toBe(false);
    expect(t).toContain("Waiters: Mary, Adeng");
  });
});

describe("BILL", () => {
  it("before payment: one complete total, amount due, and no invented 'received' figure", () => {
    const doc = buildBillDocument(billInput, brand);
    expect(doc.number).toBe("B1000321");
    expectPair(doc, "Bill #:", "B1000321");
    expectPair(doc, "TOTAL:", "900.00");
    expectPair(doc, "Payment:", "Not paid yet");
    expectPair(doc, "Amount due:", "900.00");
    expect(line(doc, "Received:")).toBeUndefined();
    const t = texts(doc);
    expect(t).toContain("This is not a payment receipt.");
    expect(t).toContain("Please pay at the cashier.");
    expect(t[t.length - 1]).toBe("Please Come Again");
    expect(doc.rows[0]).toEqual({ kind: "logo" });
  });

  it("shows payments actually recorded, and any balance still owing", () => {
    const paid = buildBillDocument({ ...billInput, payments: [{ methodLabel: "Cash", reference: null, amountTendered: 1000, change: 100 }], amountPaid: 900 }, brand);
    expectPair(paid, "Payment:", "Cash");
    expectPair(paid, "Received:", "1,000.00");
    expectPair(paid, "Change:", "100.00");
    expect(texts(paid)).not.toContain("Please pay at the cashier.");
    const part = buildBillDocument({ ...billInput, payments: [{ methodLabel: "Cash", reference: null, amountTendered: 500, change: 0 }], amountPaid: 500 }, brand);
    expectPair(part, "Balance due:", "400.00");
  });

  it("a bill not printed yet has no number to show", () => {
    const doc = buildBillDocument({ ...billInput, billNumber: null }, brand);
    expect(doc.number).toBeNull();
    expectPair(doc, "Bill #:", "(given when printed)");
  });
});

describe("KOT", () => {
  const doc = buildKotDocument(
    { ...kotInput, items: [...kotInput.items.slice(0, 2), { name: "Fresh Juice", quantity: 1, notes: "No ice\nExtra mint" }], kitchenNote: "Make well done" },
    brand
  );
  const t = texts(doc);

  it("is a kitchen ticket: K-number, Item/Qty/Notes, bold capitals, notes under their item", () => {
    expect(doc.number).toBe("K1000789");
    expectPair(doc, "KOT #:", "K1000789");
    expect(t.find((x) => x.startsWith("Item"))).toMatch(/^Item\s+Qty\s+Notes$/);
    expect(t.find((x) => x.startsWith("CHICKEN"))).toMatch(/^CHICKEN\s+1\s+-$/);
    expect(line(doc, "CHICKEN")).toMatchObject({ bold: true });
    const juice = t.findIndex((x) => x.startsWith("FRESH JUICE"));
    expect(t[juice]).toMatch(/^FRESH JUICE\s+1$/); // no "-" when it has notes
    expect(t[juice + 1]).toBe("    Note: No ice");
    expect(t[juice + 2]).toBe("    Note: Extra mint");
    expect(t).toContain("SPECIAL NOTE");
    expect(t).toContain("Make well done");
    expect(t).toContain("TOTAL ITEMS: 3");
    expect(t).toContain("KITCHEN ORDER");
    expect(t).toContain("Please prepare the above items");
    expect(t[t.length - 1]).toBe("THANK YOU");
  });

  it("never shows a price, total or any payment information", () => {
    const joined = t.join("\n");
    expect(joined).not.toMatch(/\d+\.\d\d/);
    for (const word of ["Price", "TOTAL:", "Payment", "Received", "Change", "Subtotal", "Please Come Again"]) {
      expect(joined).not.toContain(word);
    }
  });

  it("has no logo unless a manager turns it on", () => {
    expect(doc.rows.some((r) => r.kind === "logo")).toBe(false);
    const withLogo = buildKotDocument(kotInput, { ...brand, kotShowLogo: true });
    expect(withLogo.rows[0]).toEqual({ kind: "logo" });
    expect(buildFormattedTicketPayload(ticket(withLogo)).includes(Buffer.from([0x1d, 0x76, 0x30]))).toBe(true);
    expect(buildFormattedTicketPayload(ticket(doc)).includes(Buffer.from([0x1d, 0x76, 0x30]))).toBe(false);
  });
});

/**
 * Delivery details on the bill and the receipt (§ 2026-09-22). The rider
 * reads the address off the paper, so it has to survive the 48-column
 * ticket intact — and a table bill must not grow a "Deliver to:" line.
 */
describe("Online delivery details", () => {
  const delivery = { customerName: "Akon Wol", customerPhone: "0912 345 678", deliveryAddress: "Hai Malakal, Juba" };

  it("prints customer, phone and address on an online bill, under the table line", () => {
    const doc = buildBillDocument({ ...billInput, tableNumber: "ONLINE", delivery }, brand);
    expectPair(doc, "Customer:", "Akon Wol");
    expectPair(doc, "Phone:", "0912 345 678");
    expectPair(doc, "Deliver to:", "Hai Malakal, Juba");
    const t = texts(doc);
    // Directly under Table:, in the order a rider works through them:
    // who it is, how to reach them, then where it goes.
    const at = (s: string) => t.findIndex((l) => l.startsWith(s));
    expect(at("Customer:")).toBe(at("Table:") + 1);
    expect(at("Phone:")).toBe(at("Customer:") + 1);
    expect(at("Deliver to:")).toBe(at("Phone:") + 1);
  });

  it("prints them on the receipt too", () => {
    const doc = buildReceiptDocument({ ...receiptInput, tableNumber: "ONLINE", delivery }, brand);
    expectPair(doc, "Customer:", "Akon Wol");
    expectPair(doc, "Phone:", "0912 345 678");
    expectPair(doc, "Deliver to:", "Hai Malakal, Juba");
  });

  it("prints nothing at all for a dine-in table", () => {
    for (const doc of [buildBillDocument(billInput, brand), buildReceiptDocument(receiptInput, brand)]) {
      const joined = texts(doc).join("\n");
      expect(joined).not.toContain("Customer:");
      expect(joined).not.toContain("Phone:");
      expect(joined).not.toContain("Deliver to:");
    }
  });

  it("omits whichever field the order does not have", () => {
    const onlyName = buildBillDocument(
      { ...billInput, tableNumber: "ONLINE", delivery: { customerName: "Akon Wol", customerPhone: null, deliveryAddress: null } },
      brand
    );
    expect(texts(onlyName).join("\n")).toContain("Customer:");
    expect(texts(onlyName).join("\n")).not.toContain("Phone:");
    expect(texts(onlyName).join("\n")).not.toContain("Deliver to:");

    // A phone with no name still prints — a rider can work from that alone.
    const onlyPhone = buildBillDocument(
      { ...billInput, tableNumber: "ONLINE", delivery: { customerName: null, customerPhone: "0912 345 678", deliveryAddress: null } },
      brand
    );
    expectPair(onlyPhone, "Phone:", "0912 345 678");
    expect(texts(onlyPhone).join("\n")).not.toContain("Customer:");

    const neither = buildBillDocument(
      { ...billInput, tableNumber: "ONLINE", delivery: { customerName: "   ", customerPhone: null, deliveryAddress: null } },
      brand
    );
    expect(texts(neither).join("\n")).not.toContain("Customer:");
  });

  it("wraps a long address instead of running off the paper", () => {
    const long =
      "Hai Malakal, off Airport Road, third gate past the blue water tank, ask for Mama Rose compound";
    const doc = buildBillDocument({ ...billInput, tableNumber: "ONLINE", delivery: { customerName: null, customerPhone: null, deliveryAddress: long } }, brand);
    const t = texts(doc);
    for (const l of t) expect(l.length, `line over ${DOCUMENT_COLUMNS} cols: "${l}"`).toBeLessThanOrEqual(DOCUMENT_COLUMNS);
    // The label keeps its own line and the address wraps underneath it,
    // with every word preserved across the wrap.
    const start = t.findIndex((l) => l.startsWith("Deliver to:"));
    expect(start).toBeGreaterThan(-1);
    expect(t[start]).toBe("Deliver to:");
    const wrapped = t.slice(start + 1).join(" ").replace(/\s+/g, " ").trim();
    expect(wrapped.startsWith(long)).toBe(true);
  });

  it("sends no trailing whitespace to the printer for the label-only line", () => {
    const doc = buildBillDocument(
      { ...billInput, tableNumber: "ONLINE", delivery: { customerName: null, customerPhone: null, deliveryAddress: "x".repeat(60) } },
      brand
    );
    for (const l of texts(doc)) expect(l).toBe(l.trimEnd());
  });
});
