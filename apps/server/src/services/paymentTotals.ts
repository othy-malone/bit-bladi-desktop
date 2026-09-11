import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { netPaymentAmount } from "../domain/paymentMath.js";
import { PAYMENT_METHOD_CODES, type PaymentMethodCode } from "@bit-bladi/types";

export interface MethodMoneyTotals {
  /** Σ (tendered − change) of non-voided payments — what actually came in. */
  received: number;
  /** Σ completed refunds paid back out through this method. */
  refunded: number;
  /** received − refunded: what the business actually holds from sales. */
  net: number;
  /** Number of (non-voided) payments. */
  count: number;
}

export type MoneyTotals = Record<PaymentMethodCode, MethodMoneyTotals> & { total: MethodMoneyTotals };

function empty(): MethodMoneyTotals {
  return { received: 0, refunded: 0, net: 0, count: 0 };
}

/**
 * The single source of truth for "how much money came in", per payment
 * method, for any window: payments by when they were taken, completed
 * refunds by when the money went back. Shared by the business-day close,
 * the cash window, payment balances, and every sales/payment report, so
 * they can never disagree — and none of them can count change handed back
 * to a customer as money received (see netPaymentAmount).
 *
 * `window` is applied to Payment.createdAt and RefundRequest.completedAt;
 * omit it for all time.
 */
export async function moneyReceivedByMethod(window?: Prisma.DateTimeFilter): Promise<MoneyTotals> {
  const payments = await prisma.payment.findMany({
    where: { voidedAt: null, ...(window ? { createdAt: window } : {}) },
    select: { amount: true, change: true, method: { select: { code: true } } },
  });
  const refunds = await prisma.refundRequest.findMany({
    where: { status: "COMPLETED", ...(window ? { completedAt: window } : {}) },
    select: { amount: true, payment: { select: { method: { select: { code: true } } } } },
  });

  const totals = Object.fromEntries(PAYMENT_METHOD_CODES.map((code) => [code, empty()])) as MoneyTotals;
  totals.total = empty();

  for (const payment of payments) {
    const code = payment.method.code as PaymentMethodCode;
    const bucket = totals[code];
    if (!bucket) continue;
    const net = netPaymentAmount(payment);
    bucket.received += net;
    bucket.count += 1;
    totals.total.received += net;
    totals.total.count += 1;
  }
  for (const refund of refunds) {
    const code = refund.payment.method.code as PaymentMethodCode;
    const bucket = totals[code];
    if (!bucket) continue;
    bucket.refunded += Number(refund.amount);
    totals.total.refunded += Number(refund.amount);
  }
  for (const bucket of [...PAYMENT_METHOD_CODES.map((code) => totals[code]), totals.total]) {
    bucket.net = bucket.received - bucket.refunded;
  }
  return totals;
}
