/**
 * The five payment "rails" a shift is reconciled on. The three M-Pesa rails
 * all settle as methodCode MPESA and are told apart by Payment.channel —
 * exactly the strings BillPage sends when the cashier taps a button.
 *
 * Kept in one place because two things must agree on it: the shift close
 * (which totals each rail) and a shift-level discrepancy (which later has
 * to find the same payments again to show them line by line).
 *
 * ONLINE is deliberately absent (§ Online ordering, 2026-09-18). An online order was already paid on the delivery platform
 * before it reached this POS: no cash entered the drawer, no M-Pesa
 * message arrived, no card was swiped. Giving it a rail would tell the
 * cashier to count money that was never there and report them short by
 * exactly the online total. It is still a real sale — see
 * PAYMENT_METHOD_CODES, which revenue and the business day do count.
 */
export interface PaymentRail {
  key: "CASH" | "MPESA_PAYBILL" | "MPESA_SEND_MONEY" | "MPESA_POCHI" | "CARD";
  /** Shown to people, and stored as PaymentDiscrepancy.channel for M-Pesa rails. */
  label: string;
  methodCode: "CASH" | "MPESA" | "CARD";
  /** Payment.channel value for M-Pesa rails; null for cash/card. */
  paymentChannel: string | null;
}

export const PAYMENT_RAILS: readonly PaymentRail[] = [
  { key: "CASH", label: "Cash", methodCode: "CASH", paymentChannel: null },
  { key: "MPESA_PAYBILL", label: "M-Pesa PayBill", methodCode: "MPESA", paymentChannel: "M-Pesa Paybill" },
  { key: "MPESA_SEND_MONEY", label: "M-Pesa Send Money", methodCode: "MPESA", paymentChannel: "M-Pesa Send Money" },
  { key: "MPESA_POCHI", label: "M-Pesa Pochi", methodCode: "MPESA", paymentChannel: "M-Pesa Pochi la Biashara" },
  { key: "CARD", label: "Card", methodCode: "CARD", paymentChannel: null },
];

/**
 * Which rail a payment belongs to. Null means "this payment is not part of
 * any drawer count": an already-paid-online order (never on a rail at all),
 * or an M-Pesa payment whose channel isn't recognised. Every caller treats
 * null the same way — skip it — which is exactly the behaviour ONLINE needs.
 */
export function railForPayment(methodCode: string, channel: string | null): PaymentRail | null {
  if (methodCode === "CASH") return PAYMENT_RAILS[0]!;
  if (methodCode === "CARD") return PAYMENT_RAILS[4]!;
  if (methodCode === "ONLINE") return null;
  return PAYMENT_RAILS.find((r) => r.methodCode === "MPESA" && r.paymentChannel === channel) ?? null;
}

/** The rail a shift-level discrepancy was raised for, from its stored methodCode/channel. */
export function railForDiscrepancy(methodCode: string, channel: string | null): PaymentRail | null {
  if (methodCode === "CASH") return PAYMENT_RAILS[0]!;
  if (methodCode === "CARD") return PAYMENT_RAILS[4]!;
  if (methodCode === "ONLINE") return null;
  return PAYMENT_RAILS.find((r) => r.methodCode === "MPESA" && (r.label === channel || r.paymentChannel === channel)) ?? null;
}
