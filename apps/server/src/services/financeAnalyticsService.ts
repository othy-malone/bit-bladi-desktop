import { prisma } from "../lib/prisma.js";
import * as businessDayRepository from "../repositories/businessDayRepository.js";
import { periodRangeFor, toDateKey } from "../domain/periodRanges.js";
import { moneyReceivedByMethod } from "./paymentTotals.js";
import { DRAWER_PAYMENT_METHOD_CODES, PAYMENT_METHOD_CODES } from "@bit-bladi/types";
import type {
  AnalyticsPeriod,
  CashBalanceDto,
  ExpenseAnalyticsDto,
  PaymentBalancesDto,
  DrawerPaymentMethodCode,
  SalesAnalyticsDto,
} from "@bit-bladi/types";

/**
 * The sales a window contains: PAID orders, each dated by the moment its
 * bill was settled — the latest non-voided payment on it. An order is PAID
 * only once its bill is fully paid (paymentService.recordPayment), and
 * voiding a payment moves it back, so an unpaid, cancelled or voided order
 * is never a sale, and a 23:50 order paid at 00:10 is a sale of the day it
 * was paid. Each order appears once, however many payments its bill took.
 * Shared with the Reports page (reportService) so both count the same sales.
 */
export async function salesSettledIn(start: Date, end: Date) {
  const orders = await prisma.order.findMany({
    where: {
      status: "PAID",
      billOrders: { some: { bill: { payments: { some: { voidedAt: null, createdAt: { gte: start, lt: end } } } } } },
    },
    include: {
      items: true,
      waiter: true,
      // Dine-In vs Online (reportService.salesByOrderType).
      tableSession: { select: { table: { select: { kind: true } } } },
      billOrders: { select: { bill: { select: { payments: { where: { voidedAt: null }, select: { createdAt: true } } } } } },
    },
  });
  return orders.flatMap((order) => {
    const paidAt = Math.max(...order.billOrders.flatMap((bo) => bo.bill.payments.map((p) => p.createdAt.getTime())));
    return paidAt >= start.getTime() && paidAt < end.getTime() ? [{ ...order, settledAt: new Date(paidAt) }] : [];
  });
}

/**
 * "Sales" (Gross/Discounts/Net, Top Selling Items, the chart) are PAID
 * orders dated by when their bill was settled — see salesSettledIn — so
 * an order still sitting unpaid is not a sale yet, and a period's sales
 * line up with the money taken in that period. CANCELLED orders are counted
 * for the "Cancelled Orders" stat by the date they were placed.
 *
 * "Transactions"/"Average Transaction" and the payment breakdown are
 * cash-received-based (via Payment), matching the existing dashboard's
 * established meaning of "Transactions" = number of payments taken.
 *
 * `ref` is any moment inside the period wanted: now for Today, or noon of
 * the manager's chosen sales date.
 */
export async function salesAnalytics(period: AnalyticsPeriod, ref: Date = new Date()): Promise<SalesAnalyticsDto> {
  const { start, end, rangeLabel, buckets } = periodRangeFor(period, ref);

  const salesOrders = await salesSettledIn(start, end);
  const cancelledOrders = await prisma.order.count({ where: { status: "CANCELLED", createdAt: { gte: start, lt: end } } });
  // Money received per method: tendered − change, less completed refunds.
  const money = await moneyReceivedByMethod({ gte: start, lt: end });
  const expenses = await prisma.expense.findMany({
    where: { createdAt: { gte: start, lt: end }, voidedAt: null },
  });
  const withdrawals = await prisma.cashWithdrawal.findMany({
    where: { createdAt: { gte: start, lt: end }, voidedAt: null },
  });

  const grossSales = salesOrders.reduce((sum, o) => sum + Number(o.subtotal) + Number(o.taxTotal), 0);
  const discounts = salesOrders.reduce((sum, o) => sum + Number(o.discountTotal), 0);
  const netSales = grossSales - discounts;

  const transactions = money.total.count;
  // Average of what each payment actually brought in (tendered − change).
  const averageTransaction = transactions > 0 ? money.total.received / transactions : 0;
  const paymentsTotal = money.total.net;

  const expensesTotal = expenses.reduce((sum, e) => sum + Number(e.amount), 0);
  const withdrawalsTotal = withdrawals.reduce((sum, w) => sum + Number(w.amount), 0);

  // Series buckets each sale by when it was paid — one pass per order is
  // enough since buckets are contiguous and non-overlapping. Every bucket is
  // kept, so a date with no sales shows KES 0 rather than disappearing.
  const grossByBucket = new Array(buckets.length).fill(0);
  const netByBucket = new Array(buckets.length).fill(0);
  for (const order of salesOrders) {
    const idx = buckets.findIndex((b) => order.settledAt >= b.start && order.settledAt < b.end);
    if (idx === -1) continue;
    grossByBucket[idx] += Number(order.subtotal) + Number(order.taxTotal);
    netByBucket[idx] += Number(order.subtotal) + Number(order.taxTotal) - Number(order.discountTotal);
  }
  const series = buckets.map((b, i) => ({
    label: b.label,
    gross: grossByBucket[i].toFixed(2),
    net: netByBucket[i].toFixed(2),
  }));

  const paymentBreakdown = PAYMENT_METHOD_CODES.filter((code) => money[code].count > 0 || money[code].refunded > 0).map(
    (methodCode) => ({
      methodCode,
      amount: money[methodCode].net.toFixed(2),
      percentage: paymentsTotal > 0 ? Math.round((money[methodCode].net / paymentsTotal) * 1000) / 10 : 0,
    })
  );

  const itemTotals = new Map<string, { quantity: number; revenue: number }>();
  for (const order of salesOrders) {
    for (const item of order.items) {
      const existing = itemTotals.get(item.nameSnapshot) ?? { quantity: 0, revenue: 0 };
      existing.quantity += item.quantity;
      existing.revenue += Number(item.priceSnapshot) * item.quantity;
      itemTotals.set(item.nameSnapshot, existing);
    }
  }
  const topSellingItems = [...itemTotals.entries()]
    .map(([name, v]) => ({ name, quantity: v.quantity, revenue: v.revenue.toFixed(2) }))
    .sort((a, b) => b.quantity - a.quantity)
    .slice(0, 10);

  // "What's actually left of the business's earnings" (product decision,
  // 2026-09-07): Total Sales − Discounts − Expenses − Withdrawals, which is
  // exactly netSales − expenses − withdrawals since netSales is already
  // gross-minus-discounts. Deliberately keeps Sales/Net Sales above
  // untouched — this is a separate, additional figure, not a replacement.
  const remainingEarnings = netSales - expensesTotal - withdrawalsTotal;

  return {
    period,
    rangeLabel,
    startDate: toDateKey(start),
    today: toDateKey(new Date()),
    grossSales: grossSales.toFixed(2),
    discounts: discounts.toFixed(2),
    netSales: netSales.toFixed(2),
    transactions,
    averageTransaction: averageTransaction.toFixed(2),
    cancelledOrders,
    expenses: expensesTotal.toFixed(2),
    cashWithdrawals: withdrawalsTotal.toFixed(2),
    remainingEarnings: remainingEarnings.toFixed(2),
    series,
    paymentBreakdown,
    topSellingItems,
  };
}

export async function expenseAnalytics(period: AnalyticsPeriod, ref: Date = new Date()): Promise<ExpenseAnalyticsDto> {
  const { start, end, rangeLabel, buckets } = periodRangeFor(period, ref);

  const expenses = await prisma.expense.findMany({
    where: { createdAt: { gte: start, lt: end }, voidedAt: null },
    include: { category: true },
  });

  const totalExpenses = expenses.reduce((sum, e) => sum + Number(e.amount), 0);

  const amountByBucket = new Array(buckets.length).fill(0);
  for (const expense of expenses) {
    const idx = buckets.findIndex((b) => expense.createdAt >= b.start && expense.createdAt < b.end);
    if (idx === -1) continue;
    amountByBucket[idx] += Number(expense.amount);
  }
  const series = buckets.map((b, i) => ({ label: b.label, amount: amountByBucket[i].toFixed(2) }));

  const byCategoryMap = new Map<string, number>();
  for (const expense of expenses) {
    byCategoryMap.set(expense.category.name, (byCategoryMap.get(expense.category.name) ?? 0) + Number(expense.amount));
  }
  const byCategory = [...byCategoryMap.entries()]
    .map(([categoryName, amount]) => ({
      categoryName,
      amount: amount.toFixed(2),
      percentage: totalExpenses > 0 ? Math.round((amount / totalExpenses) * 1000) / 10 : 0,
    }))
    .sort((a, b) => Number(b.amount) - Number(a.amount));

  return { period, rangeLabel, totalExpenses: totalExpenses.toFixed(2), series, byCategory };
}

/**
 * Shared by the live dashboard preview (cashBalance, below) and
 * businessDayService.close(), which needs the same numbers to freeze onto
 * the BusinessDay row at the moment of closing — before its own closedAt
 * is set, so windowEnd is passed in explicitly rather than read from `day`.
 */
export async function computeCashWindow(
  day: { openingCash: unknown; openedAt: Date },
  windowEnd: Date
): Promise<{ openingCash: number; cashSales: number; cashExpenses: number; cashWithdrawals: number; expectedCash: number }> {
  const cashExpenseRows = await prisma.expense.findMany({
    where: { createdAt: { gte: day.openedAt, lte: windowEnd }, voidedAt: null, paymentMethod: "CASH" },
  });
  // Only a withdrawal actually taken from the Cash balance touches the
  // physical till — a Card or M-Pesa withdrawal moves money the owner never
  // held as cash in the first place (§9, product decision 2026-09-07: Step
  // 5 lets a withdrawal be taken from any of the 3 payment balances).
  const withdrawalRows = await prisma.cashWithdrawal.findMany({
    where: { createdAt: { gte: day.openedAt, lte: windowEnd }, voidedAt: null, paymentMethod: "CASH" },
  });
  // Cash sales = cash actually kept: tendered − change, less completed cash
  // refunds (money that physically went back out of the till). Netted into
  // cash sales rather than added as new lines, so the opening + sales −
  // expenses − withdrawals equation on the dashboard still adds up exactly.
  const money = await moneyReceivedByMethod({ gte: day.openedAt, lte: windowEnd });

  const openingCash = Number(day.openingCash);
  const cashSales = money.CASH.net;
  const cashExpenses = cashExpenseRows.reduce((sum, e) => sum + Number(e.amount), 0);
  const cashWithdrawals = withdrawalRows.reduce((sum, w) => sum + Number(w.amount), 0);
  const expectedCash = openingCash + cashSales - cashExpenses - cashWithdrawals;

  return { openingCash, cashSales, cashExpenses, cashWithdrawals, expectedCash };
}

/**
 * Live preview of the current (or most-recently-closed) business day's cash
 * position. otherCashIncome is always 0 — see CashBalanceDto's doc comment.
 */
export async function cashBalance(): Promise<CashBalanceDto> {
  const day = (await businessDayRepository.findCurrent()) ?? (await businessDayRepository.findMostRecent());
  if (!day) {
    return {
      openingCash: "0.00",
      cashSales: "0.00",
      otherCashIncome: "0.00",
      cashExpenses: "0.00",
      cashWithdrawals: "0.00",
      expectedCash: "0.00",
      actualCashCounted: null,
      cashDifference: null,
    };
  }

  const windowEnd = day.closedAt ?? new Date();
  const totals = await computeCashWindow(day, windowEnd);
  const actualCashCounted = day.actualCashCounted !== null ? Number(day.actualCashCounted) : null;

  return {
    openingCash: totals.openingCash.toFixed(2),
    cashSales: totals.cashSales.toFixed(2),
    otherCashIncome: "0.00",
    cashExpenses: totals.cashExpenses.toFixed(2),
    cashWithdrawals: totals.cashWithdrawals.toFixed(2),
    expectedCash: totals.expectedCash.toFixed(2),
    actualCashCounted: actualCashCounted !== null ? actualCashCounted.toFixed(2) : null,
    cashDifference: actualCashCounted !== null ? (actualCashCounted - totals.expectedCash).toFixed(2) : null,
  };
}

/**
 * The business's current, all-time balance in each of the 3 payment
 * channels (§ Payment Balances, product decision 2026-09-07): everything
 * ever received via that method, minus every expense and withdrawal ever
 * taken from it. Unlike salesAnalytics/expenseAnalytics this has no date
 * range — it's "what does the business actually have right now," which by
 * definition isn't reset by the Today/Week/Month/Year selector (see
 * PaymentBalancesDto's doc comment for why BusinessDay.openingCash is
 * deliberately excluded).
 */
export async function paymentBalances(): Promise<PaymentBalancesDto> {
  // All-time money received (tendered − change, less completed refunds).
  const money = await moneyReceivedByMethod();
  const expenses = await prisma.expense.findMany({ where: { voidedAt: null } });
  const withdrawals = await prisma.cashWithdrawal.findMany({ where: { voidedAt: null } });

  // Only the three rails the business actually holds money in. Money a
  // delivery platform kept is never a balance the restaurant can spend from
  // or count, so it is reported separately as onlinePaid below.
  //
  // Note what is NOT special here: an online order settled at the counter in
  // cash lands in CASH like any other cash, because moneyReceivedByMethod
  // groups by the payment's method and has no idea the order came from the
  // Online tile. That is exactly the behaviour wanted — where the money was
  // received is what decides the balance, not how the order arrived.
  const balances: Record<DrawerPaymentMethodCode, number> = {
    CASH: money.CASH.net,
    MPESA: money.MPESA.net,
    CARD: money.CARD.net,
  };
  for (const expense of expenses) {
    const code = expense.paymentMethod as DrawerPaymentMethodCode;
    if (code in balances) balances[code] -= Number(expense.amount);
  }
  for (const withdrawal of withdrawals) {
    const code = withdrawal.paymentMethod as DrawerPaymentMethodCode;
    if (code in balances) balances[code] -= Number(withdrawal.amount);
  }

  const onlinePaid = money.ONLINE.net;

  // The card's four figures added up: the three drawer balances plus Paid
  // Online (§ Total Revenue, 2026-09-19 — it used to stop at the drawer
  // rails, leaving Paid Online off the headline figure entirely).
  //
  // Note what the three drawer figures already are: money received on that
  // method MINUS every expense and withdrawal taken from it. So this is
  // "held + held by the platform", not gross takings — despite the card
  // being labelled Total Revenue on the dashboard (a name that predates
  // this change; see PaymentBalancesDto).
  //
  // Each bucket comes from the payment records, not from the rendered
  // cards, so nothing is counted twice: a payment has exactly one
  // methodCode and lands in exactly one of the four. Online Cash/M-Pesa/
  // Card are CASH/MPESA/CARD payments carrying an "Online ..." channel, so
  // they are already inside those three and are never added again here.
  const total = DRAWER_PAYMENT_METHOD_CODES.reduce((sum, code) => sum + balances[code], 0) + onlinePaid;

  return {
    cash: balances.CASH.toFixed(2),
    mpesa: balances.MPESA.toFixed(2),
    card: balances.CARD.toFixed(2),
    onlinePaid: onlinePaid.toFixed(2),
    total: total.toFixed(2),
  };
}
