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
