/**
 * The six payment "rails" a shift is reconciled on. The four M-Pesa rails
 * all settle as methodCode MPESA and are told apart by Payment.channel —
 * exactly the strings BillPage sends when the cashier taps a button.
 *
 * Kept in one place because two things must agree on it: the shift close
 * (which totals each rail) and a shift-level discrepancy (which later has
 * to find the same payments again to show them line by line).
 *
 * The methodCode ONLINE is deliberately absent (§ Online ordering,
 * 2026-09-18). An order already paid on the delivery platform reached this
 * POS with no cash in the drawer, no M-Pesa message and no card swiped.
 * Giving it a rail would tell the cashier to count money that was never
 * there and report them short by exactly the online total. It is still a
 * real sale — see PAYMENT_METHOD_CODES, which revenue and the business day
 * do count.
 *
 * MPESA_ONLINE is a different thing entirely and IS a rail (§ online
 * settlement, 2026-09-19): M-Pesa the cashier really took at the counter
 * for an order that happened to come from the Online tile. The money is
 * ordinary M-Pesa; only the channel says where the order came from.
 */
import { ONLINE_PAYMENT_CHANNELS } from "@bit-bladi/types";
import type { ShiftRailKey } from "@bit-bladi/types";

export interface PaymentRail {
  /**
   * Typed from SHIFT_COUNT_FIELD_BY_RAIL, so a rail added here without a
   * counted column there — or named differently from it — fails to compile
   * instead of quietly becoming a rail nobody can enter a figure for.
   */
  key: ShiftRailKey;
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
  // M-Pesa taken for an online order (§ online settlement, 2026-09-19). It
  // is ordinary M-Pesa money — it lands in the M-Pesa account like the three
  // above — but it needs a rail of its own so the cashier can count it:
  // without one, railForPayment would return null for its channel, the
  // expected M-Pesa figure would be short by that amount, and every close
  // would raise a false overage against whichever rail it really arrived on.
  { key: "MPESA_ONLINE", label: "Online M-Pesa", methodCode: "MPESA", paymentChannel: ONLINE_PAYMENT_CHANNELS.MPESA },
  { key: "CARD", label: "Card", methodCode: "CARD", paymentChannel: null },
];

/** Looked up by key, not index, so reordering the list can't silently repoint these. */
const CASH_RAIL = PAYMENT_RAILS.find((r) => r.key === "CASH")!;
const CARD_RAIL = PAYMENT_RAILS.find((r) => r.key === "CARD")!;

/**
 * Which rail a payment belongs to. Null means "this payment is not part of
 * any drawer count": an already-paid-online order (never on a rail at all),
 * or an M-Pesa payment whose channel isn't recognised. Every caller treats
 * null the same way — skip it — which is exactly the behaviour ONLINE needs.
 */
export function railForPayment(methodCode: string, channel: string | null): PaymentRail | null {
  if (methodCode === "CASH") return CASH_RAIL;
  if (methodCode === "CARD") return CARD_RAIL;
  if (methodCode === "ONLINE") return null;
  return PAYMENT_RAILS.find((r) => r.methodCode === "MPESA" && r.paymentChannel === channel) ?? null;
}

/** The rail a shift-level discrepancy was raised for, from its stored methodCode/channel. */
export function railForDiscrepancy(methodCode: string, channel: string | null): PaymentRail | null {
  if (methodCode === "CASH") return CASH_RAIL;
  if (methodCode === "CARD") return CARD_RAIL;
  if (methodCode === "ONLINE") return null;
  return PAYMENT_RAILS.find((r) => r.methodCode === "MPESA" && (r.label === channel || r.paymentChannel === channel)) ?? null;
}
