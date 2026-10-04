import { prisma } from "../lib/prisma.js";
import * as businessDayRepository from "../repositories/businessDayRepository.js";
import * as cancellationRepository from "../repositories/cancellationRepository.js";
import { toBusinessDayDto } from "./mappers.js";
import { moneyReceivedByMethod } from "./paymentTotals.js";
import { salesSettledIn } from "./financeAnalyticsService.js";
import { periodRangeFor } from "../domain/periodRanges.js";
import { netPaymentAmount } from "../domain/paymentMath.js";
import {
  ORDER_TYPE_LABELS,
  ORDER_TYPES,
  PAYMENT_METHOD_CODES,
  PAYMENT_METHOD_LABELS,
} from "@bit-bladi/types";
import type {
  CancellationReportRow,
  CancellationStatus,
  DailySummaryDto,
  OrderType,
  PaymentMethodCode,
  PaymentReportRow,
  OnlinePaymentMethodRow,
  ProductReportRow,
  SalesByOrderTypeRow,
  StaffReportRow,
  StaffTitle,
} from "@bit-bladi/types";

/**
 * Reports are scoped to the currently-open business day (§20). If none is
 * open — most often right after "Close Day" — fall back to the most
 * recently opened one, so the closing report is still visible immediately
 * instead of appearing to reset to empty the instant the day closes.
 */
async function currentWindow() {
  const day = (await businessDayRepository.findCurrent()) ?? (await businessDayRepository.findMostRecent());
  return { day, from: day?.openedAt ?? new Date(0) };
}

export async function dailySummary(): Promise<DailySummaryDto> {
  const { day, from } = await currentWindow();

  const orders = day
    ? await prisma.order.findMany({ where: { businessDayId: day.id }, include: { items: true } })
    : [];
  // Money actually received: tendered − change, less completed refunds —
  // never the tendered amount (a KES 800 bill paid with 1,000 is an 800 sale).
  const money = await moneyReceivedByMethod({ gte: from });
  const pendingCancellations = await prisma.cancellationRequest.count({ where: { status: "PENDING" } });
  // Real tables only. The ONLINE pseudo-table never goes OCCUPIED
  // (orderService), but scoping the count makes that a property of the query
  // rather than something this figure has to trust.
  const tablesOccupied = await prisma.restaurantTable.count({
    where: { status: "OCCUPIED", kind: "DINE_IN" },
  });

  const totalSales = money.total.net;
  const cancelledOrders = orders.filter((o) => o.status === "CANCELLED").length;
  const discountsTotal = orders.reduce((sum, o) => sum + Number(o.discountTotal), 0);

  const paymentTotals = new Map<PaymentMethodCode, number>(
    PAYMENT_METHOD_CODES.filter((code) => money[code].count > 0 || money[code].refunded > 0).map((code) => [
      code,
      money[code].net,
    ])
  );

  const itemTotals = new Map<string, { quantity: number; revenue: number }>();
  for (const order of orders) {
    for (const item of order.items) {
      const existing = itemTotals.get(item.nameSnapshot) ?? { quantity: 0, revenue: 0 };
      existing.quantity += item.quantity;
      existing.revenue += Number(item.priceSnapshot) * item.quantity;
      itemTotals.set(item.nameSnapshot, existing);
    }
  }
  const topSellingItems = [...itemTotals.entries()]
    .map(([name, v]) => ({ name, quantity: v.quantity, revenue: v.revenue.toString() }))
    .sort((a, b) => b.quantity - a.quantity)
    .slice(0, 10);

  return {
    businessDay: day ? toBusinessDayDto(day) : null,
    totalSales: totalSales.toString(),
    totalTransactions: money.total.count,
    cancelledOrders,
    pendingCancellations,
    tablesOccupied,
    discountsTotal: discountsTotal.toString(),
    paymentBreakdown: [...paymentTotals.entries()].map(([methodCode, total]) => ({
      methodCode,
      total: total.toString(),
    })),
    topSellingItems,
  };
}

/**
 * The Product/Staff/Payment/Cancellation reports cover one restaurant-local
 * calendar date — `ref`'s, or today's when omitted — rebuilt from the saved
 * orders, payments and requests, never from a running total or the open
 * business day (which can stay open for days). Today is just the live view
 * of the same report, so nothing is lost when the date moves on. Sales are
 * counted exactly as the Dashboard counts them (salesSettledIn).
 */
function dateWindow(ref?: Date) {
  const { start, end } = periodRangeFor("DAILY", ref ?? new Date());
  return { start, end };
}

export async function productReport(ref?: Date): Promise<ProductReportRow[]> {
  const { start, end } = dateWindow(ref);
  const orders = await salesSettledIn(start, end);

  const totals = new Map<string, { quantity: number; revenue: number }>();
  for (const order of orders) {
    for (const item of order.items) {
      const existing = totals.get(item.nameSnapshot) ?? { quantity: 0, revenue: 0 };
      existing.quantity += item.quantity;
      existing.revenue += Number(item.priceSnapshot) * item.quantity;
      totals.set(item.nameSnapshot, existing);
    }
  }

  return [...totals.entries()]
    .map(([name, v]) => ({ name, quantitySold: v.quantity, revenue: v.revenue.toString() }))
    .sort((a, b) => b.quantitySold - a.quantitySold);
}

export async function staffReport(ref?: Date): Promise<StaffReportRow[]> {
  const { start, end } = dateWindow(ref);

  // Waiters: the sales (paid orders) they served that date. Cashiers: the
  // payments they took that date.
  const waiterOrders = await salesSettledIn(start, end);
  const waiterTotals = new Map<string, { name: string; title: StaffTitle | null; count: number; total: number }>();
  for (const order of waiterOrders) {
    const existing = waiterTotals.get(order.waiterId) ?? {
      name: order.waiter.name,
      title: (order.waiter.staffTitle as StaffTitle | null) ?? null,
      count: 0,
      total: 0,
    };
    existing.count += 1;
    existing.total += Number(order.total);
    waiterTotals.set(order.waiterId, existing);
  }

  const payments = await prisma.payment.findMany({
    where: { createdAt: { gte: start, lt: end }, voidedAt: null },
    include: { cashier: true },
  });
  const cashierTotals = new Map<string, { name: string; count: number; total: number }>();
  for (const payment of payments) {
    const existing = cashierTotals.get(payment.cashierId) ?? { name: payment.cashier.name, count: 0, total: 0 };
    existing.count += 1;
    existing.total += netPaymentAmount(payment);
    cashierTotals.set(payment.cashierId, existing);
  }

  const rows: StaffReportRow[] = [];
  for (const [userId, v] of waiterTotals) {
    rows.push({ userId, name: v.name, role: "WAITER", title: v.title, count: v.count, totalAmount: v.total.toString() });
  }
  for (const [userId, v] of cashierTotals) {
    rows.push({ userId, name: v.name, role: "CASHIER", title: null, count: v.count, totalAmount: v.total.toString() });
  }
  return rows;
}

export async function paymentReport(ref?: Date): Promise<PaymentReportRow[]> {
  const { start, end } = dateWindow(ref);
  const money = await moneyReceivedByMethod({ gte: start, lt: end });

  return PAYMENT_METHOD_CODES.filter((code) => money[code].count > 0 || money[code].refunded > 0).map((methodCode) => ({
    methodCode,
    total: money[methodCode].net.toString(),
    count: money[methodCode].count,
  }));
}

/**
 * Sales split by how the order reached the restaurant — Dine-In vs Online,
 * the only two order types that exist (§ Sales by Order Type) — for one
 * restaurant-local calendar date (today when omitted). Built from the same
 * paid sales as every other report (salesSettledIn), so its two totals add
 * up to that date's Gross Sales: a new way of grouping numbers that were
 * always there, not a new number.
 *
 * Takeaway is deliberately NOT a category here. A takeaway is sold as
 * ordinary "Take Away ..." menu items on an ordinary order, so it already
 * appears in the Product Report by item and inside whichever order type it
 * was rung up under — inventing a third bucket for it would double-count
 * the same sale in two different ways.
 *
 * Unpaid, cancelled and voided orders are excluded: they are not sales.
 */
export async function salesByOrderType(ref?: Date): Promise<SalesByOrderTypeRow[]> {
  const { start, end } = dateWindow(ref);
  const orders = await salesSettledIn(start, end);

  const totals = new Map<OrderType, { orderCount: number; total: number }>(
    ORDER_TYPES.map((kind) => [kind, { orderCount: 0, total: 0 }])
  );
  for (const order of orders) {
    const kind = order.tableSession.table.kind as OrderType;
    const bucket = totals.get(kind);
    if (!bucket) continue;
    bucket.orderCount += 1;
    bucket.total += Number(order.total);
  }

  return ORDER_TYPES.map((kind) => ({
    kind,
    label: ORDER_TYPE_LABELS[kind],
    orderCount: totals.get(kind)!.orderCount,
    total: totals.get(kind)!.total.toFixed(2),
  }));
}

/**
 * Where the money for online orders actually arrived (§ Online payment
 * tracking, 2026-09-18): every non-voided payment on a bill whose session
 * sits on the ONLINE pseudo-table, grouped by the method the cashier chose.
 *
 * An online order can be settled any way a dine-in one can — the customer
 * pays the rider in cash, sends M-Pesa, taps a card at the counter, or the
 * delivery platform already took the money ("Paid Online"). Only the last
 * one never reaches a till, which is why it is the only row flagged
 * isOffCounter and the only method excluded from shift reconciliation
 * (domain/paymentRails.ts).
 *
 * This DOUBLE-COUNTS NOTHING: these same payments are already counted once
 * each in Sales, Transactions, Revenue, the Payment Breakdown and the
 * payment balances. This is a filtered view of them, never an addition —
 * it answers "of the money that came in, how much was for online orders and
 * on which rail", and its total is a subset of that date's takings.
 *
 * Scoped to one restaurant-local calendar date (today when omitted), by when
 * each payment was taken — like the Payment Report.
 */
export async function onlinePaymentsByMethod(ref?: Date): Promise<OnlinePaymentMethodRow[]> {
  const { start, end } = dateWindow(ref);

  const payments = await prisma.payment.findMany({
    where: {
      voidedAt: null,
      createdAt: { gte: start, lt: end },
      bill: { tableSession: { table: { kind: "ONLINE" } } },
    },
    include: { method: true },
  });

  const totals = new Map<PaymentMethodCode, { count: number; total: number }>();
  for (const payment of payments) {
    const code = payment.method.code as PaymentMethodCode;
    const bucket = totals.get(code) ?? { count: 0, total: 0 };
    // tendered − change, never the tendered figure: a KES 800 online order
    // paid with 1,000 in cash brought in 800.
    bucket.total += netPaymentAmount(payment);
    bucket.count += 1;
    totals.set(code, bucket);
  }

  // Every method, including the zeroes — "no online order was paid in cash
  // that day" is a real answer, and a row that vanishes is one the owner has
  // to go looking for.
  return PAYMENT_METHOD_CODES.map((methodCode) => ({
    methodCode,
    label: PAYMENT_METHOD_LABELS[methodCode],
    count: totals.get(methodCode)?.count ?? 0,
    total: (totals.get(methodCode)?.total ?? 0).toFixed(2),
    isOffCounter: methodCode === "ONLINE",
  }));
}

/** Cancellation requests made on the date (any outcome). */
export async function cancellationReport(ref?: Date): Promise<CancellationReportRow[]> {
  const { start, end } = dateWindow(ref);
  const requests = await cancellationRepository.findAllCancellations({ from: start, to: end });
  return requests.map((r) => ({
    orderNumber: r.order.orderNumber,
    tableNumber: r.order.tableSession.table.number,
    requestedByName: r.requestedBy.name,
    decidedByName: r.decidedBy?.name ?? null,
    status: r.status as CancellationStatus,
    reason: r.reason,
    orderTotal: r.order.total.toString(),
    createdAt: r.createdAt.toISOString(),
  }));
}
