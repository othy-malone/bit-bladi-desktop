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
import { documentToTicketLines } from "./documents.js";
import { LOGO_TICKET_LINE } from "./logoTicket.js";
import { formatMoney } from "@bit-bladi/types";
import type { PrintDocumentDto, ShiftReportDto } from "@bit-bladi/types";

type PrinterRow = {
  name: string;
  connectionType: string;
  ip: string | null;
  port: number;
  windowsPrinterName: string | null;
};

/**
 * The one place that actually talks to hardware — every print* function
 * below builds its own ticket, then hands it here. Always logs the ticket
 * too (useful for diagnosing a real printer that connects fine but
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

/**
 * Prints one document (receipt, bill or KOT — see printing/documents.ts)
 * on the first enabled printer assigned to `types`. The rows are the same
 * ones the on-screen preview shows, so paper and preview always match.
 */
async function printDocument(
  document: PrintDocumentDto,
  types: ("KOT" | "RECEIPT" | "ALL")[],
  noPrinterReason: string,
  logLabel: string
): Promise<{ success: boolean; reason?: string }> {
  const printer = await prisma.printer.findFirst({
    where: { isEnabled: true, OR: types.map((type) => ({ type })) },
  });
  if (!printer) {
    return { success: false, reason: noPrinterReason };
  }
  const lines = documentToTicketLines(document);
  return dispatchToPrinter(printer, ticketLinesToPlainText(lines), logLabel, () => buildFormattedTicketPayload(lines));
}

/**
 * PrinterService abstraction (§10, §32): business logic never talks to
 * printer hardware directly, it calls these and gets back success/failure.
 * Printing is deliberately non-blocking and failure-tolerant (§9, §33) —
 * the caller has already committed the order/payment; this only reports
 * success/failure so printedAt/printFailedAt can be recorded and a manual
 * retry offered. No printer configured, or one configured but unreachable,
 * both correctly report failure rather than faking success.
 *
 * A printer takes a KOT if it's dedicated to KOT or assigned "ALL" (the
 * one-printer default); receipts, bills and shift reports go to RECEIPT or
 * ALL — see the Printer model comment in schema.prisma.
 */
export function printKitchenTicket(document: PrintDocumentDto) {
  return printDocument(document, ["KOT", "ALL"], "No printer is configured for KOT", "kitchen printer");
}

/** The customer receipt, after a payment or on reprint. */
export function printReceiptTicket(document: PrintDocumentDto) {
  return printDocument(document, ["RECEIPT", "ALL"], "No printer is configured for receipts", "receipt printer");
}

/**
 * The waiter's pre-payment bill (§ product decision 2026-09-03), printed
 * directly to hardware (§ product decision 2026-09-09 — press the button
 * once, it goes straight to the printer).
 */
export function printBillTicket(document: PrintDocumentDto) {
  return printDocument(document, ["RECEIPT", "ALL"], "No printer is configured for bills/receipts", "bill printer");
}

/**
 * The SHORTAGE / ACCOUNTABILITY FORM. Goes to the same printer as bills
 * and receipts — it is office paper, not a kitchen ticket, and this
 * restaurant has one printer anyway (see the Printer model comment).
 */
export function printAccountabilityTicket(document: PrintDocumentDto) {
  return printDocument(
    document,
    ["RECEIPT", "ALL"],
    "No printer is configured for bills/receipts",
    "accountability form printer"
  );
}

/**
 * A plain-text ticket with the logo printed above it (the shift report).
 */
function withLogo(text: string): TicketLine[] {
  return [LOGO_TICKET_LINE, ...text.split("\n").map((line): TicketLine => (line ? { text: line } : { blank: true }))];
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

/** The printed shift report: logo, then the report text. */
export function buildShiftReportTicketLines(report: ShiftReportDto): TicketLine[] {
  return withLogo(formatShiftReportTicket(report));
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

  const lines = buildShiftReportTicketLines(report);
  return dispatchToPrinter(printer, ticketLinesToPlainText(lines), "shift report printer", () =>
    buildFormattedTicketPayload(lines)
  );
}
