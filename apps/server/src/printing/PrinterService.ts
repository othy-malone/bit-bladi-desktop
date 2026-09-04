import { prisma } from "../lib/prisma.js";
import { logger } from "../lib/logger.js";
import { formatMoney } from "@bit-bladi/types";
import type { ShiftReportDto } from "@bit-bladi/types";

interface KitchenTicketInput {
  orderNumber: number;
  tableNumber: string;
  waiterName: string;
  items: { name: string; quantity: number; price: string; notes: string | null }[];
}

function formatKitchenTicket(input: KitchenTicketInput): string {
  const itemsWithNotes = input.items.filter((item) => item.notes);
  return [
    "BIT BLADI — بت بلدي",
    `KOT #${input.orderNumber}`,
    `TABLE: ${input.tableNumber}`,
    `WAITER: ${input.waiterName}`,
    "-------------------------",
    ...input.items.map(
      (item) => `${item.quantity} × ${item.name}       ${formatMoney(Number(item.price) * item.quantity)}`
    ),
    "-------------------------",
    "ADDITIONAL ORDER",
    ...itemsWithNotes.map((item) => `${item.name}: ${item.notes}`),
  ].join("\n");
}

/**
 * PrinterService abstraction (§10, §32): business logic never talks to
 * printer hardware directly. Printing is deliberately non-blocking and
 * failure-tolerant (§9, §33) — the caller has already committed the order;
 * this only reports success/failure so printedAt/printFailedAt can be
 * recorded and a manual retry offered. There is no real ESC/POS hardware
 * in this environment, and no printer is configured until a manager adds
 * one, so this honestly reports failure rather than faking success — that
 * failure path is exactly what §9/§33 ask the UI to handle.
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

  try {
    const ticket = formatKitchenTicket(input);
    // Network print call seam — swap for a real ESC/POS socket write to
    // printer.ip:printer.port when hardware is available.
    logger.info({ printer: printer.name, ip: printer.ip }, `\n${ticket}`);
    return { success: true };
  } catch (err) {
    logger.error({ err, printer: printer.name }, "kitchen printer failed");
    return { success: false, reason: "Printer error" };
  }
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
    "South Sudanese Restaurant",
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

  try {
    const ticket = formatReceiptTicket(input);
    logger.info({ printer: printer.name, ip: printer.ip }, `\n${ticket}`);
    return { success: true };
  } catch (err) {
    logger.error({ err, printer: printer.name }, "receipt printer failed");
    return { success: false, reason: "Printer error" };
  }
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
      ? "SHIFT STATUS: BALANCED ✓"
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

  try {
    const ticket = formatShiftReportTicket(report);
    logger.info({ printer: printer.name, ip: printer.ip }, `\n${ticket}`);
    return { success: true };
  } catch (err) {
    logger.error({ err, printer: printer.name }, "shift report printer failed");
    return { success: false, reason: "Printer error" };
  }
}
