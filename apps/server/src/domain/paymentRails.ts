/**
 * The five payment "rails" a shift is reconciled on. The three M-Pesa rails
 * all settle as methodCode MPESA and are told apart by Payment.channel —
 * exactly the strings BillPage sends when the cashier taps a button.
 *
 * Kept in one place because two things must agree on it: the shift close
 * (which totals each rail) and a shift-level discrepancy (which later has
 * to find the same payments again to show them line by line).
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

/** Which rail a payment belongs to, or null for an M-Pesa payment with an unrecognised channel. */
export function railForPayment(methodCode: string, channel: string | null): PaymentRail | null {
  if (methodCode === "CASH") return PAYMENT_RAILS[0]!;
  if (methodCode === "CARD") return PAYMENT_RAILS[4]!;
  return PAYMENT_RAILS.find((r) => r.methodCode === "MPESA" && r.paymentChannel === channel) ?? null;
}

/** The rail a shift-level discrepancy was raised for, from its stored methodCode/channel. */
export function railForDiscrepancy(methodCode: string, channel: string | null): PaymentRail | null {
  if (methodCode === "CASH") return PAYMENT_RAILS[0]!;
  if (methodCode === "CARD") return PAYMENT_RAILS[4]!;
  return PAYMENT_RAILS.find((r) => r.methodCode === "MPESA" && (r.label === channel || r.paymentChannel === channel)) ?? null;
}
