import type { PrintDocumentDto, PrintDocumentRow, ReceiptPriceMode } from "@bit-bladi/types";
import type { TicketLine } from "./escPosClient.js";
import { LOGO_TICKET_LINE } from "./logoTicket.js";

/**
 * The three printed documents — RECEIPT, BILL and KOT — each defined ONCE
 * here as rows, and drawn from those rows by every output: the thermal
 * printer (documentToTicketLines), the receipt PDF (DocumentPdf.ts) and the
 * on-screen preview (the POS renders the same rows). So what staff preview
 * is exactly what prints.
 *
 * These builders only lay data out. Every figure — lines, subtotal,
 * discount, total, payments — is computed by the existing billing rules and
 * passed in by documentService; nothing here recalculates money.
 */

/**
 * Characters per line on the thermal printer. The restaurant's Xprinter
 * XP-80 is an 80 mm printer: 576 dots across ÷ 12-dot Font A = 48 columns.
 * If a 58 mm printer (32 columns) is ever installed, change it here.
 */
export const DOCUMENT_COLUMNS = 48;
// Item | Qty | Price-or-Notes on the 48-column grid (two spaces after Item).
const QTY_WIDTH = 4;
const LAST_WIDTH = 12;
const ITEM_WIDTH = DOCUMENT_COLUMNS - QTY_WIDTH - LAST_WIDTH - 2;

export interface DocumentBranding {
  name: string;
  phone: string;
  address: string;
  kotShowLogo: boolean;
  priceMode: ReceiptPriceMode;
}

export interface DocumentLine {
  name: string;
  quantity: number;
  unitPrice: number;
}

/**
 * Who an online order is going to, printed on its bill and its receipt
 * (§ delivery details on documents, 2026-09-22). The rider and the kitchen
 * hand-off both need it on paper; before this it lived only on screen.
 *
 * Dine-in passes null and prints nothing: a customer sitting at T03 has no
 * delivery address, and a blank "Customer:" line on every table bill would
 * be noise. Both fields are optional on the order itself, so either may be
 * missing and each prints only if it is actually there.
 */
export interface DeliveryDetails {
  customerName: string | null;
  /** The number the rider actually calls when they cannot find the place. */
  customerPhone: string | null;
  deliveryAddress: string | null;
}

export interface ReceiptDocumentInput {
  receiptNumber: number;
  tableNumber: string;
  waiterNames: string[];
  paidAt: Date;
  lines: DocumentLine[];
  subtotal: number;
  discountTotal: number;
  /** The complete bill total (every live order on the table). */
  total: number;
  methodLabel: string;
  reference: string | null;
  /** What the customer handed over for this payment. */
  amountTendered: number;
  change: number;
  /** What this payment actually brought in (tendered − change). */
  amountPaid: number;
  /** Online orders only; null for dine-in. */
  delivery?: DeliveryDetails | null;
}

export interface BillDocumentInput {
  /** Null only for a bill not printed yet — its number is reserved at first print. */
  billNumber: number | null;
  tableNumber: string;
  waiterNames: string[];
  /** When the bill was printed (or now, for a preview before first print). */
  at: Date;
  lines: DocumentLine[];
  subtotal: number;
  discountTotal: number;
  total: number;
  /** Payments already recorded against this bill (none before the cashier takes money). */
  payments: { methodLabel: string; reference: string | null; amountTendered: number; change: number }[];
  amountPaid: number;
  /** Online orders only; null for dine-in. */
  delivery?: DeliveryDetails | null;
}

export interface KotDocumentInput {
  orderNumber: number;
  tableNumber: string;
  waiterName: string;
  createdAt: Date;
  items: { name: string; quantity: number; notes: string | null }[];
  /** The order-level kitchen note. */
  kitchenNote: string | null;
}

// ── Formatting ───────────────────────────────────────────────────────

/** Amounts on documents: two decimals with thousands separators — 1,500.00. */
export function money(value: number): string {
  return value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

const pad2 = (n: number) => String(n).padStart(2, "0");
/** DD/MM/YYYY in the computer's own local time (the restaurant's clock). */
export function formatDocumentDate(date: Date): string {
  return `${pad2(date.getDate())}/${pad2(date.getMonth() + 1)}/${date.getFullYear()}`;
}
/** HH:MM, 24-hour, local time. */
export function formatDocumentTime(date: Date): string {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

export const receiptDocumentNumber = (n: number) => `R${n}`;
export const billDocumentNumber = (n: number) => `B${n}`;
export const kotDocumentNumber = (orderNumber: number) => `K${orderNumber}`;

// ── Shared blocks ────────────────────────────────────────────────────

const pair = (label: string, value: string): PrintDocumentRow => ({ kind: "pair", label, value });

/**
 * A label and its value, dropping the row entirely when there is no value.
 *
 * A long value gets a wrapped line of its own under the label rather than
 * being crammed beside it: formatPairLines right-aligns the value at its
 * full length and wraps only the LABEL, so a delivery address in a pair row
 * would run straight past the 48-column ticket. A "note" row wraps properly
 * on all three surfaces — thermal, PDF and the on-screen preview.
 */
function labelledText(label: string, value: string | null): PrintDocumentRow[] {
  // Staff type addresses across several lines; collapse to one run of words
  // so the wrapping is the document's decision, not the typing's.
  const text = (value ?? "").replace(/\s+/g, " ").trim();
  if (!text) return [];
  if (label.length + 1 + text.length <= DOCUMENT_COLUMNS) return [pair(label, text)];
  return [pair(label, ""), { kind: "note", text }];
}

/**
 * Customer, phone and delivery address for an online order; nothing at all
 * for dine-in. In that order deliberately: who it is, how to reach them,
 * then where it goes — the sequence a rider works through.
 */
function deliveryRows(delivery: DeliveryDetails | null | undefined): PrintDocumentRow[] {
  if (!delivery) return [];
  return [
    ...labelledText("Customer:", delivery.customerName),
    ...labelledText("Phone:", delivery.customerPhone),
    ...labelledText("Deliver to:", delivery.deliveryAddress),
  ];
}

function header(branding: DocumentBranding, waiterNames: string[], showLogo: boolean): PrintDocumentRow[] {
  const rows: PrintDocumentRow[] = [];
  if (showLogo) rows.push({ kind: "logo" });
  rows.push({ kind: "center", text: branding.name, bold: true, large: true });
  // Settings-driven: a line only appears once a manager has filled it in.
  if (branding.address.trim()) rows.push({ kind: "center", text: branding.address.trim() });
  if (branding.phone.trim()) rows.push({ kind: "center", text: `Tel: ${branding.phone.trim()}` });
  if (waiterNames.length > 0) {
    rows.push({ kind: "center", text: `${waiterNames.length > 1 ? "Waiters" : "Waiter"}: ${waiterNames.join(", ")}` });
  }
  rows.push({ kind: "divider" });
  return rows;
}

function itemTable(lines: DocumentLine[], priceMode: ReceiptPriceMode): PrintDocumentRow[] {
  return [
    { kind: "columns", item: "Item", qty: "Qty", last: "Price", header: true, bold: true },
    ...lines.map(
      (line): PrintDocumentRow => ({
        kind: "columns",
        item: line.name,
        qty: String(line.quantity),
        last: money(priceMode === "UNIT_PRICE" ? line.unitPrice : line.unitPrice * line.quantity),
      })
    ),
  ];
}

function totals(subtotal: number, discountTotal: number, total: number): PrintDocumentRow[] {
  return [
    pair("Subtotal:", money(subtotal)),
    ...(discountTotal > 0.005 ? [pair("Discount:", `-${money(discountTotal)}`)] : []),
    { kind: "pair", label: "TOTAL:", value: money(total), bold: true, large: true },
  ];
}

const customerFooter: PrintDocumentRow[] = [
  { kind: "blank" },
  { kind: "center", text: "THANK YOU", bold: true },
  { kind: "divider" },
  { kind: "center", text: "Please Come Again" },
];

// ── The three documents ──────────────────────────────────────────────

/** RECEIPT — the customer's completed transaction record. */
export function buildReceiptDocument(input: ReceiptDocumentInput, branding: DocumentBranding): PrintDocumentDto {
  // A split/part payment's receipt covers less than the bill — say what this
  // payment actually came to, so TOTAL isn't read as "all paid".
  const isPartOfBill = Math.abs(input.amountPaid - input.total) >= 0.005;
  return {
    kind: "RECEIPT",
    number: receiptDocumentNumber(input.receiptNumber),
    rows: [
      ...header(branding, input.waiterNames, true),
      pair("Table:", input.tableNumber),
      ...deliveryRows(input.delivery),
      pair("Date:", formatDocumentDate(input.paidAt)),
      pair("Time:", formatDocumentTime(input.paidAt)),
      pair("Receipt #:", receiptDocumentNumber(input.receiptNumber)),
      { kind: "divider" },
      ...itemTable(input.lines, branding.priceMode),
      { kind: "divider" },
      ...totals(input.subtotal, input.discountTotal, input.total),
      { kind: "divider" },
      pair("Payment:", input.methodLabel),
      ...(input.reference ? [pair("Reference:", input.reference)] : []),
      pair("Received:", money(input.amountTendered)),
      pair("Change:", money(input.change)),
      ...(isPartOfBill ? [pair("Paid:", money(input.amountPaid))] : []),
      ...customerFooter,
    ],
  };
}

/**
 * BILL — the table's complete bill: every live order merged into one list
 * and ONE total. It's normally printed before the customer pays, so the
 * payment block reports what has actually been recorded so far — never an
 * invented "received" figure.
 */
export function buildBillDocument(input: BillDocumentInput, branding: DocumentBranding): PrintDocumentDto {
  const balance = Math.max(0, input.total - input.amountPaid);
  const paymentRows: PrintDocumentRow[] =
    input.payments.length === 0
      ? [pair("Payment:", "Not paid yet"), pair("Amount due:", money(input.total))]
      : [
          ...input.payments.flatMap((p) => [
            pair("Payment:", p.methodLabel),
            ...(p.reference ? [pair("Reference:", p.reference)] : []),
            pair("Received:", money(p.amountTendered)),
            pair("Change:", money(p.change)),
          ]),
          ...(balance > 0.005 ? [pair("Balance due:", money(balance))] : []),
        ];

  return {
    kind: "BILL",
    number: input.billNumber !== null ? billDocumentNumber(input.billNumber) : null,
    rows: [
      ...header(branding, input.waiterNames, true),
      pair("Table:", input.tableNumber),
      ...deliveryRows(input.delivery),
      pair("Date:", formatDocumentDate(input.at)),
      pair("Time:", formatDocumentTime(input.at)),
      pair("Bill #:", input.billNumber !== null ? billDocumentNumber(input.billNumber) : "(given when printed)"),
      { kind: "divider" },
      ...itemTable(input.lines, branding.priceMode),
      { kind: "divider" },
      ...totals(input.subtotal, input.discountTotal, input.total),
      { kind: "divider" },
      ...paymentRows,
      { kind: "blank" },
      { kind: "center", text: "This is not a payment receipt." },
      ...(balance > 0.005 ? [{ kind: "center", text: "Please pay at the cashier." } as PrintDocumentRow] : []),
      ...customerFooter,
    ],
  };
}

/**
 * KOT — the kitchen's preparation ticket for ONE sent order. No prices, no
 * totals, no payment: item names are bold capitals so the kitchen can read
 * them at a glance, with any note written under its item.
 *
 * And deliberately NO customer or delivery details, even for an online
 * order (product decision, 2026-09-22). The bill and the receipt carry the
 * name and address for whoever takes the food out; the kitchen cooks from
 * the items and the note, and nothing here should be read as an oversight
 * to be helpfully filled in later.
 */
export function buildKotDocument(input: KotDocumentInput, branding: DocumentBranding): PrintDocumentDto {
  const splitLines = (text: string | null) =>
    (text ?? "")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
  const totalItems = input.items.reduce((sum, item) => sum + item.quantity, 0);
  const kitchenNote = splitLines(input.kitchenNote);

  return {
    kind: "KOT",
    number: kotDocumentNumber(input.orderNumber),
    rows: [
      ...header(branding, [input.waiterName], branding.kotShowLogo),
      pair("Table:", input.tableNumber),
      pair("Date:", formatDocumentDate(input.createdAt)),
      pair("Time:", formatDocumentTime(input.createdAt)),
      { kind: "pair", label: "KOT #:", value: kotDocumentNumber(input.orderNumber), bold: true },
      { kind: "divider" },
      { kind: "columns", item: "Item", qty: "Qty", last: "Notes", header: true, bold: true },
      ...input.items.flatMap((item): PrintDocumentRow[] => {
        const notes = splitLines(item.notes);
        return [
          { kind: "columns", item: item.name.toUpperCase(), qty: String(item.quantity), last: notes.length ? "" : "-", bold: true },
          ...notes.map((note): PrintDocumentRow => ({ kind: "note", text: `Note: ${note}` })),
        ];
      }),
      ...(kitchenNote.length
        ? [
            { kind: "divider" } as PrintDocumentRow,
            { kind: "center", text: "SPECIAL NOTE", bold: true } as PrintDocumentRow,
            ...kitchenNote.map((line): PrintDocumentRow => ({ kind: "center", text: line, bold: true })),
          ]
        : []),
      { kind: "divider" },
      { kind: "center", text: `TOTAL ITEMS: ${totalItems}`, bold: true },
      { kind: "divider" },
      { kind: "center", text: "KITCHEN ORDER", bold: true, large: true },
      { kind: "blank" },
      { kind: "center", text: "Please prepare the above items" },
      { kind: "center", text: "as soon as possible." },
      { kind: "divider" },
      { kind: "center", text: "THANK YOU", bold: true },
    ],
  };
}

// ── Thermal printer rendering (48 columns) ───────────────────────────

/** Splits text into lines of at most `first` chars, then `rest` chars, breaking at spaces where possible. */

export interface AccountabilityResponsibleLine {
  name: string;
  role: string;
  amount: number;
  signed: boolean;
}

export interface AccountabilityDocumentInput {
  billNumber: number | null;
  tableNumber: string | null;
  /** When the bill was run up — the original trading date, never the date this form is printed. */
  originalAt: Date;
  /** When this form was printed. */
  printedAt: Date;
  waiterName: string | null;
  cashierName: string | null;
  expected: number;
  actual: number;
  shortage: number;
  reason: string;
  reviewedByName: string | null;
  postedByName: string | null;
  responsible: AccountabilityResponsibleLine[];
  /** Assigned to nobody yet — printed so it can be filled in by hand at the meeting. */
  unassigned: number;
  staffRecovered: number;
  customerRecovered: number;
  writtenOff: number;
  outstanding: number;
  /** A readable stage, e.g. "AWAITING SIGNATURE". */
  status: string;
}

/**
 * SHORTAGE / ACCOUNTABILITY FORM — the document a responsible person
 * actually signs.
 *
 * Deliberately NOT the customer's bill. A bill is a demand for payment
 * from a customer; this is an internal record of money that went missing
 * and who has accepted responsibility for it, and the normal bill printing
 * path is untouched by it (§ "do not make the responsible person sign the
 * normal customer bill").
 *
 * Two dates appear and are labelled differently on purpose: the date the
 * bill was run up, which never changes, and the date this form was
 * printed, which is usually later. Confusing the two is the single
 * likeliest way for an argument about a shortage to go wrong.
 */
export function buildAccountabilityDocument(
  input: AccountabilityDocumentInput,
  branding: DocumentBranding
): PrintDocumentDto {
  const responsibleRows: PrintDocumentRow[] =
    input.responsible.length === 0
      ? [{ kind: "center", text: "NOBODY HAS BEEN MADE RESPONSIBLE YET", bold: true }]
      : input.responsible.flatMap((person): PrintDocumentRow[] => [
          { kind: "pair", label: person.name, value: money(person.amount), bold: true },
          { kind: "note", text: `${person.role}${person.signed ? " - signed" : " - not yet signed"}` },
        ]);

  // A ruled line per person, because each of them signs for their own
  // share — a shared shortage is not one signature covering everybody.
  const signatureRows: PrintDocumentRow[] = (
    input.responsible.length === 0 ? [{ name: "Responsible person", role: "", amount: 0, signed: false }] : input.responsible
  ).flatMap((person): PrintDocumentRow[] => [
    { kind: "signature", label: `${person.name}${person.role ? ` (${person.role})` : ""}` },
    { kind: "blank" },
  ]);

  const recoveryRows: PrintDocumentRow[] = [
    ...(input.staffRecovered > 0.005 ? [pair("Recovered from staff:", money(input.staffRecovered))] : []),
    ...(input.customerRecovered > 0.005 ? [pair("Paid by customer:", money(input.customerRecovered))] : []),
    ...(input.writtenOff > 0.005 ? [pair("Written off:", money(input.writtenOff))] : []),
  ];

  return {
    kind: "ACCOUNTABILITY",
    number: input.billNumber !== null ? billDocumentNumber(input.billNumber) : null,
    rows: [
      ...header(branding, [], true),
      { kind: "center", text: "SHORTAGE / ACCOUNTABILITY FORM", bold: true },
      { kind: "blank" },
      pair("Bill #:", input.billNumber !== null ? billDocumentNumber(input.billNumber) : "n/a"),
      pair("Table:", input.tableNumber ?? "n/a"),
      // The trading date this money belongs to. It does not move because
      // the form was printed, or paid, on a later day.
      pair("Original date:", formatDocumentDate(input.originalAt)),
      pair("Original time:", formatDocumentTime(input.originalAt)),
      pair("Waiter:", input.waiterName ?? "n/a"),
      pair("Cashier:", input.cashierName ?? "n/a"),
      { kind: "divider" },
      pair("Expected:", money(input.expected)),
      pair("Actually received:", money(input.actual)),
      { kind: "pair", label: "SHORTAGE:", value: money(input.shortage), bold: true },
      { kind: "blank" },
      { kind: "pair", label: "Reason:", value: "" },
      { kind: "note", text: input.reason },
      { kind: "divider" },
      { kind: "center", text: "RESPONSIBILITY", bold: true },
      ...responsibleRows,
      ...(input.unassigned > 0.005
        ? [
            { kind: "blank" } as PrintDocumentRow,
            pair("Not yet assigned:", money(input.unassigned)),
          ]
        : []),
      ...(recoveryRows.length > 0 ? [{ kind: "divider" } as PrintDocumentRow, ...recoveryRows] : []),
      { kind: "pair", label: "STILL OUTSTANDING:", value: money(input.outstanding), bold: true },
      { kind: "divider" },
      pair("Reviewed by:", input.reviewedByName ?? "not yet reviewed"),
      pair("Status:", input.status),
      { kind: "blank" },
      { kind: "center", text: "I accept responsibility for the amount", bold: false },
      { kind: "center", text: "shown against my name above." },
      { kind: "blank" },
      ...signatureRows,
      { kind: "divider" },
      { kind: "signature", label: `Manager approval${input.postedByName ? ` - ${input.postedByName}` : ""}` },
      { kind: "blank" },
      pair("Form printed:", `${formatDocumentDate(input.printedAt)} ${formatDocumentTime(input.printedAt)}`),
      { kind: "blank" },
      { kind: "center", text: "Internal record - not a customer bill." },
    ],
  };
}

function wrapWords(text: string, first: number, rest: number): string[] {
  const lines: string[] = [];
  let current = "";
  let limit = first;
  for (const word of text.split(/\s+/).filter(Boolean)) {
    let remaining = word;
    while (remaining.length > 0) {
      const candidate = current ? `${current} ${remaining}` : remaining;
      if (candidate.length <= limit) {
        current = candidate;
        remaining = "";
      } else if (current) {
        lines.push(current);
        current = "";
        limit = rest;
      } else {
        // A single word longer than the line — hard-split it.
        lines.push(remaining.slice(0, limit));
        remaining = remaining.slice(limit);
        limit = rest;
      }
    }
  }
  if (current || lines.length === 0) lines.push(current);
  return lines;
}

/**
 * One label/value pair as fixed-width lines: label left, value flush right
 * on the first line. A too-long label wraps onto indented lines below.
 */
export function formatPairLines(label: string, value: string, width = DOCUMENT_COLUMNS): string[] {
  const room = width - value.length - 1; // always at least one space before the value
  const indent = "   ";
  const [firstLabel, ...more] = wrapWords(label, Math.max(1, room), width - indent.length);
  return [
    // trimEnd: a label with no value (the first line of a wrapped address
    // block) must not send a line of trailing spaces to the printer. A
    // non-empty value already ends the line, so this changes nothing else.
    (firstLabel! + " ".repeat(Math.max(1, width - firstLabel!.length - value.length)) + value).trimEnd(),
    ...more.map((line) => indent + line),
  ];
}

/**
 * One Item / Qty / Price-or-Notes row. A long item name wraps inside its own
 * column (continuation lines indented), so Qty and Price never move.
 */
export function formatColumnLines(item: string, qty: string, last: string): string[] {
  const [first, ...more] = wrapWords(item, ITEM_WIDTH, ITEM_WIDTH - 2);
  return [
    // trimEnd: a KOT item with notes has an empty Notes cell — no trailing blanks to the printer.
    (first!.padEnd(ITEM_WIDTH) + "  " + qty.padStart(QTY_WIDTH) + last.padStart(LAST_WIDTH)).trimEnd(),
    ...more.map((line) => `  ${line}`),
  ];
}

/** The document as styled thermal-printer lines (ESC/POS bold/centre/tall per line). */
export function documentToTicketLines(doc: PrintDocumentDto, width = DOCUMENT_COLUMNS): TicketLine[] {
  const lines: TicketLine[] = [];
  for (const row of doc.rows) {
    switch (row.kind) {
      case "logo":
        lines.push(LOGO_TICKET_LINE);
        break;
      case "center":
        lines.push({ text: row.text, align: "center", bold: row.bold, tall: row.large });
        break;
      case "pair":
        for (const text of formatPairLines(row.label, row.value, width)) {
          lines.push({ text, bold: row.bold, tall: row.large });
        }
        break;
      case "columns":
        for (const text of formatColumnLines(row.item, row.qty, row.last)) {
          lines.push({ text, bold: row.bold });
        }
        break;
      case "note":
        for (const text of wrapWords(row.text, width - 4, width - 6)) {
          lines.push({ text: `    ${text}` });
        }
        break;
      case "signature":
        // A line long enough to actually sign on, with who signs it
        // written underneath — the same shape on the printer, the PDF
        // and the on-screen preview.
        lines.push({ blank: true });
        lines.push({ text: ".".repeat(Math.min(width, 34)) });
        lines.push({ text: row.label });
        break;
      case "divider":
        lines.push({ text: "-".repeat(width) });
        break;
      case "blank":
        lines.push({ blank: true });
        break;
    }
  }
  return lines;
}
