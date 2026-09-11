/**
 * Pure payment math (§13, §29, §39). Overpayment (cash tendered above the
 * balance) is accepted and reported back as change — `applied` is what
 * actually counts against the balance, capped so a bill is never
 * internally "overpaid".
 */
export function calculatePaymentSplit(
  amountTendered: number,
  balance: number
): { applied: number; change: number } {
  return {
    applied: Math.min(amountTendered, balance),
    change: Math.max(0, amountTendered - balance),
  };
}

export function isFullyPaid(amountPaidSoFar: number, appliedAmount: number, total: number): boolean {
  return amountPaidSoFar + appliedAmount >= total;
}

/**
 * THE rule for what a payment is worth to the business:
 *
 *   amount handed over by the customer − change handed back = payment received
 *
 * Payment.amount stores what was TENDERED (the historical record of what the
 * customer handed over, never rewritten) and Payment.change what went back.
 * Every total — shift, business day, reports, cash expected, balances,
 * accountability, refunds — must count this net figure, never the tendered
 * one: a KES 800 bill paid with KES 1,000 is an KES 800 sale.
 */
export function netPaymentAmount(payment: { amount: unknown; change: unknown }): number {
  return Number(payment.amount) - Number(payment.change);
}

/** Σ netPaymentAmount over payments (callers filter out voided ones first). */
export function sumNetPayments(payments: { amount: unknown; change: unknown }[]): number {
  return payments.reduce((sum, p) => sum + netPaymentAmount(p), 0);
}
