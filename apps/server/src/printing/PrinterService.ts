import { prisma } from "../lib/prisma.js";
import { logger } from "../lib/logger.js";
import {
  buildFormattedTicketPayload,
  buildTicketPayload,
  sendToNetworkPrinter,
  ticketLinesToPlainText,
} from "./escPosClient.js";
import type { TicketLine } from "./escPosClient.js";
import { sendToWindowsPrinter } from "./windowsPrintClient.js";
import { formatMoney } from "@bit-bladi/types";
import type { ShiftReportDto } from "@bit-bladi/types";

interface KitchenTicketInput {
  orderNumber: number;
  tableNumber: string;
  waiterName: string;
  createdAt: Date;
  // Order-level note (createOrderSchema's `notes`) — distinct from each
  // item's own `notes` (modifiers). Previously captured on the order but
  // never actually reached the kitchen ticket at all.
  kitchenNote: string | null;
  items: { name: string; quantity: number; price: string; notes: string | null }[];
}

type PrinterRow = {
  name: string;
  connectionType: string;
  ip: string | null;
  port: number;
  windowsPrinterName: string | null;
};

/**
 * The one place that actually talks to hardware — every print* function
 * below builds its own ticket text, then hands it here. Always logs the
 * ticket too (useful for diagnosing a real printer that connects fine but
 * produces garbled output), then dispatches to whichever real transport
 * this printer is configured for and reports exactly what happened — no
 * more "success" once a printer row exists regardless of whether it's
 * actually reachable (§9, §32, §33: the failure/retry path only means
 * something if failure is honest). NETWORK (Wi-Fi/Ethernet, raw TCP) and
 * WINDOWS (USB/LPT/any locally installed printer, via the print spooler)
 * are the two real transports — see connectionType's doc comment in
 * schema.prisma for why both exist.
 */
async function dispatchToPrinter(
  printer: PrinterRow,
  ticket: string,
  logLabel: string,
  buildPayload: (text: string) => Buffer = buildTicketPayload
): Promise<{ success: boolean; reason?: string }> {
  logger.info(
    { printer: printer.name, connectionType: printer.connectionType, ip: printer.ip, windowsPrinterName: printer.windowsPrinterName },
    `\n${ticket}`
  );
  try {
    const payload = buildPayload(ticket);
    const result =
      printer.connectionType === "WINDOWS"
        ? await sendToWindowsPrinter(printer.windowsPrinterName ?? "", payload)
        : await sendToNetworkPrinter(printer.ip ?? "", printer.port, payload);
    if (!result.success) {
      logger.error({ printer: printer.name, reason: result.reason }, `${logLabel} failed`);
    }
    return result;
  } catch (err) {
    logger.error({ err, printer: printer.name }, `${logLabel} threw unexpectedly`);
    return { success: false, reason: err instanceof Error ? err.message : "Printer error" };
  }
}

const SEPARATOR = "-------------------------";

/**
 * Builds the kitchen ticket as structured, styled lines (see TicketLine)
 * instead of a plain string — bold headers/item names and centered
 * header/footer are real ESC/POS commands on the actual printer, not just
 * visual decoration in a log line. Deliberately no pricing on this ticket
 * (kitchen preparation only, not a bill) and no truncation anywhere — a
 * long item name or kitchen note just wraps on the printer's own auto-wrap,
 * same as it always has.
 *
 * This restaurant currently only ever takes dine-in, table-based orders
 * (there is no takeaway/delivery/pickup order-taking flow anywhere in the
 * app, and no customer-name/delivery-address field on an order) — so the
 * order-type line always reads "DINE-IN". The line is still its own small
 * function so a future takeaway/delivery flow has one obvious place to
 * extend, but building that flow itself is out of scope here.
 */
function formatOrderTypeLine(tableNumber: string): string {
  return `TABLE ${tableNumber}                DINE-IN`;
}

function buildKitchenTicketLines(input: KitchenTicketInput): TicketLine[] {
  const totalItems = input.items.reduce((sum, item) => sum + item.quantity, 0);
  const time = input.createdAt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

  const lines: TicketLine[] = [
    { blank: true },
    { text: "BIT BLADI", align: "center", bold: true, doubleSize: true },
    { text: "بت بلدي", align: "center" },
    { text: "KITCHEN ORDER", align: "center", bold: true },
    { blank: true },
    { text: SEPARATOR },
    { text: `KOT #${input.orderNumber}`.padEnd(20) + time, bold: true },
    { text: formatOrderTypeLine(input.tableNumber), bold: true },
    { text: `WAITER: ${input.waiterName}` },
    { text: SEPARATOR },
    { blank: true },
  ];

  input.items.forEach((item, index) => {
    lines.push({ text: `${item.quantity} x  ${item.name}`, bold: true });
    // A modifier/note is free text a waiter typed (no structured modifiers
    // list exists in the data model) — split on newlines so each becomes
    // its own bullet directly under the item it belongs to, rather than
    // one run-on line.
    for (const noteLine of (item.notes ?? "").split("\n").map((l) => l.trim()).filter(Boolean)) {
      lines.push({ text: `      - ${noteLine}` });
    }
    if (index < input.items.length - 1) {
      lines.push({ blank: true });
    }
  });

  lines.push({ blank: true }, { text: SEPARATOR });

  if (input.kitchenNote) {
    lines.push(
      { text: "SPECIAL NOTE", align: "center", bold: true },
      { text: SEPARATOR }
    );
    for (const noteLine of input.kitchenNote.split("\n").map((l) => l.trim()).filter(Boolean)) {
      lines.push({ text: noteLine, bold: true });
    }
    lines.push({ text: SEPARATOR });
  }

  lines.push(
    { text: `TOTAL ITEMS: ${totalItems}`, bold: true },
    { text: SEPARATOR },
    { blank: true },
    { text: "KITCHEN", align: "center", bold: true },
    { blank: true }
  );

  return lines;
}

/**
 * PrinterService abstraction (§10, §32): business logic never talks to
 * printer hardware directly, it calls these and gets back success/failure.
 * Printing is deliberately non-blocking and failure-tolerant (§9, §33) —
 * the caller has already committed the order; this only reports
 * success/failure so printedAt/printFailedAt can be recorded and a manual
 * retry offered. Real network printing (see escPosClient.ts, product
 * decision 2026-09-07) means failure here is now genuinely honest in both
 * directions — no printer configured, or a printer configured but
 * unreachable/wrong IP, both correctly report failure rather than faking
 * success — that failure path is exactly what §9/§33 ask the UI to handle.
 */
export async function printKitchenTicket(
  input: KitchenTicketInput
): Promise<{ success: boolean; reason?: string }> {
  // A printer is eligible for a KOT job if it's dedicated to KOT specifically,
  // or assigned "ALL" (the one-printer-mode default that also takes receipts)
  // — see the Printer model comment in schema.prisma.
  const printer = await prisma.printer.findFirst({
    where: { isEnabled: true, OR: [{ type: "KOT" }, { type: "ALL" }] },
  });
  if (!printer) {
    return { success: false, reason: "No printer is configured for KOT" };
  }

  const lines = buildKitchenTicketLines(input);
  return dispatchToPrinter(printer, ticketLinesToPlainText(lines), "kitchen printer", () =>
    buildFormattedTicketPayload(lines)
  );
}

interface ReceiptTicketInput {
  receiptNumber: number;
  orderNumbers: number[];
  tableNumber: string;
  waiterName: string;
  cashierName: string;
  methodLabel: string;
  reference: string | null;
  createdAt: Date;
  lines: { name: string; quantity: number; price: string }[];
  subtotal: string;
  discountTotal: string;
  billTotal: string;
  amountPaid: string;
  change: string;
}

function formatReceiptTicket(input: ReceiptTicketInput): string {
  return [
    "BIT BLADI",
    "بت بلدي",
    "S. Sudanese Restaurant",
    "Tel: 0798022831",
    "",
    `Table: ${input.tableNumber}`,
    `Order: ${input.orderNumbers.map((n) => `#${n}`).join(", ")}`,
    `Waiter: ${input.waiterName}`,
    `Date: ${input.createdAt.toLocaleDateString()}`,
    `Time: ${input.createdAt.toLocaleTimeString()}`,
    "",
    ...input.lines.map(
      (line) =>
        `${line.name}${line.quantity > 1 ? ` x${line.quantity}` : ""}  ${formatMoney(
          Number(line.price) * line.quantity,
          { withSymbol: false }
        )}`
    ),
    "--------------------------",
    `Subtotal  ${formatMoney(input.subtotal, { withSymbol: false })}`,
    ...(Number(input.discountTotal) > 0
      ? [`Discount  -${formatMoney(input.discountTotal, { withSymbol: false })}`]
      : []),
    `TOTAL  ${formatMoney(input.billTotal, { withSymbol: false })}`,
    `Payment: ${input.methodLabel}`,
    ...(input.reference ? [`Reference: ${input.reference}`] : []),
    `Paid  ${formatMoney(input.amountPaid, { withSymbol: false })}`,
    ...(Number(input.change) > 0 ? [`Change  ${formatMoney(input.change, { withSymbol: false })}`] : []),
    `Receipt #${input.receiptNumber}`,
    `Cashier: ${input.cashierName}`,
    "",
    "Thank You",
  ].join("\n");
}

/** Same honest-fail pattern as the kitchen printer (§9, §32, §33) — no RECEIPT printer configured means printing fails, not fakes success. */
export async function printReceiptTicket(
  input: ReceiptTicketInput
): Promise<{ success: boolean; reason?: string }> {
  const printer = await prisma.printer.findFirst({
    where: { isEnabled: true, OR: [{ type: "RECEIPT" }, { type: "ALL" }] },
  });
  if (!printer) {
    return { success: false, reason: "No printer is configured for receipts" };
  }

  return dispatchToPrinter(printer, formatReceiptTicket(input), "receipt printer");
}

function formatShiftReportTicket(report: ShiftReportDto): string {
  const { shift } = report;
  return [
    "BIT BLADI",
    "بت بلدي",
    "FINAL SHIFT REPORT",
    "",
    `Cashier: ${shift.cashierName}`,
    `Shift: #${shift.shiftNumber}`,
    `Date: ${new Date(shift.closedAt ?? shift.openedAt).toLocaleDateString()}`,
    "--------------------------",
    `Opening Cash:      ${formatMoney(shift.openingCash, { withSymbol: false })}`,
    `Cash Sales:        ${formatMoney(report.cashSales, { withSymbol: false })}`,
    `M-Pesa Paybill:    ${formatMoney(report.mpesaPaybill, { withSymbol: false })}`,
    `M-Pesa Send Money: ${formatMoney(report.mpesaSendMoney, { withSymbol: false })}`,
    `M-Pesa Pochi:      ${formatMoney(report.mpesaPochi, { withSymbol: false })}`,
    `Card Sales:        ${formatMoney(report.cardSales, { withSymbol: false })}`,
    `Total Sales:       ${formatMoney(report.totalSales, { withSymbol: false })}`,
    "--------------------------",
    `Expected Cash:     ${formatMoney(String(Number(shift.openingCash) + Number(report.cashSales)), { withSymbol: false })}`,
    `Cash Counted:      ${formatMoney(shift.cashCounted ?? "0", { withSymbol: false })}`,
    `Cash Difference:   ${formatMoney(shift.cashDifference ?? "0", { withSymbol: false })}`,
    "--------------------------",
    `Paid Orders:       ${report.paidOrders}`,
    `Cancelled Orders:  ${report.cancelledOrders}`,
    `Discounts:         ${formatMoney(report.discountsTotal, { withSymbol: false })}`,
    `Pending Bills:     ${report.pendingBillsCount}`,
    "",
    report.status === "BALANCED"
      ? "SHIFT STATUS: BALANCED"
      : [
          "SHIFT STATUS: CLOSED WITH MANAGER OVERRIDE",
          `Override reason: ${shift.overrideReason ?? "-"}`,
          `Overridden by: ${shift.overrideByName ?? "-"}`,
        ].join("\n"),
  ].join("\n");
}

/** Reuses the RECEIPT-or-ALL printer — the final shift report is a business document, not a kitchen ticket, so it shares the receipt printer's capability (§ one-printer architecture). */
export async function printShiftReportTicket(
  report: ShiftReportDto
): Promise<{ success: boolean; reason?: string }> {
  const printer = await prisma.printer.findFirst({
    where: { isEnabled: true, OR: [{ type: "RECEIPT" }, { type: "ALL" }] },
  });
  if (!printer) {
    return { success: false, reason: "No printer is configured for receipts" };
  }

  return dispatchToPrinter(printer, formatShiftReportTicket(report), "shift report printer");
}

interface BillTicketInput {
  tableNumber: string;
  waiterName: string;
  printedAt: Date;
  lines: { name: string; quantity: number; price: string }[];
  total: string;
}

function formatBillTicket(input: BillTicketInput): string {
  return [
    "BIT BLADI",
    "بت بلدي",
    "S. Sudanese Restaurant",
    "Tel: 0798022831",
    "",
    "BILL",
    "",
    `Table: ${input.tableNumber}`,
    `Waiter: ${input.waiterName}`,
    `Date: ${input.printedAt.toLocaleDateString()}`,
    `Time: ${input.printedAt.toLocaleTimeString()}`,
    "",
    ...input.lines.map(
      (line) =>
        `${line.name}${line.quantity > 1 ? ` x${line.quantity}` : ""}  ${formatMoney(
          Number(line.price) * line.quantity,
          { withSymbol: false }
        )}`
    ),
    "--------------------------",
    `TOTAL  ${formatMoney(input.total, { withSymbol: false })}`,
    "",
    "This is not a payment receipt.",
    "Please pay at the cashier",
  ].join("\n");
}

/**
 * The waiter's pre-payment bill (§ product decision 2026-09-03), printed
 * directly to hardware instead of generated as a PDF for on-screen preview
 * (§ product decision 2026-09-09 — matches how a KOT prints: press the
 * button once, it goes straight to the printer, no intermediate preview
 * step). Reuses the RECEIPT-or-ALL printer, same reasoning as the shift
 * report above — this is a customer-facing business document, not a
 * kitchen ticket. Same honest-fail pattern as every other printer* function
 * here: no printer configured, or a real transport failure, is a failure
 * the caller must surface, never a faked success.
 */
export async function printBillTicket(input: BillTicketInput): Promise<{ success: boolean; reason?: string }> {
  const printer = await prisma.printer.findFirst({
    where: { isEnabled: true, OR: [{ type: "RECEIPT" }, { type: "ALL" }] },
  });
  if (!printer) {
    return { success: false, reason: "No printer is configured for bills/receipts" };
  }

  return dispatchToPrinter(printer, formatBillTicket(input), "bill printer");
}
