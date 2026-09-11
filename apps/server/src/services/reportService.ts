import { prisma } from "../lib/prisma.js";
import * as businessDayRepository from "../repositories/businessDayRepository.js";
import * as cancellationRepository from "../repositories/cancellationRepository.js";
import { toBusinessDayDto } from "./mappers.js";
import { moneyReceivedByMethod } from "./paymentTotals.js";
import { netPaymentAmount } from "../domain/paymentMath.js";
import { PAYMENT_METHOD_CODES } from "@bit-bladi/types";
import type {
  CancellationReportRow,
  CancellationStatus,
  DailySummaryDto,
  PaymentMethodCode,
  PaymentReportRow,
  ProductReportRow,
  StaffReportRow,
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
  const tablesOccupied = await prisma.restaurantTable.count({ where: { status: "OCCUPIED" } });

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

export async function productReport(): Promise<ProductReportRow[]> {
  const { day } = await currentWindow();
  const orders = day
    ? await prisma.order.findMany({ where: { businessDayId: day.id }, include: { items: true } })
    : [];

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

export async function staffReport(): Promise<StaffReportRow[]> {
  const { day, from } = await currentWindow();

  const waiterOrders = day
    ? await prisma.order.findMany({ where: { businessDayId: day.id }, include: { waiter: true } })
    : [];
  const waiterTotals = new Map<string, { name: string; count: number; total: number }>();
  for (const order of waiterOrders) {
    const existing = waiterTotals.get(order.waiterId) ?? { name: order.waiter.name, count: 0, total: 0 };
    existing.count += 1;
    existing.total += Number(order.total);
    waiterTotals.set(order.waiterId, existing);
  }

  const payments = await prisma.payment.findMany({
    where: { createdAt: { gte: from }, voidedAt: null },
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
    rows.push({ userId, name: v.name, role: "WAITER", count: v.count, totalAmount: v.total.toString() });
  }
  for (const [userId, v] of cashierTotals) {
    rows.push({ userId, name: v.name, role: "CASHIER", count: v.count, totalAmount: v.total.toString() });
  }
  return rows;
}

export async function paymentReport(): Promise<PaymentReportRow[]> {
  const { from } = await currentWindow();
  const money = await moneyReceivedByMethod({ gte: from });

  return PAYMENT_METHOD_CODES.filter((code) => money[code].count > 0 || money[code].refunded > 0).map((methodCode) => ({
    methodCode,
    total: money[methodCode].net.toString(),
    count: money[methodCode].count,
  }));
}

export async function cancellationReport(): Promise<CancellationReportRow[]> {
  const requests = await cancellationRepository.findAllCancellations();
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
