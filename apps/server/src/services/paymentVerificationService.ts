import type { PaymentMethodCode, UnconfirmedPaymentDto } from "@bit-bladi/types";
import { prisma } from "../lib/prisma.js";

/**
 * Payments nobody has confirmed yet (production hardening H4).
 *
 * There is no M-Pesa (Daraja) or card-terminal connection: an M-Pesa or card
 * payment is recorded from the reference the cashier types in, and nothing
 * checks it automatically. So each one stays "unverified" until a person
 * other than whoever recorded it confirms it against the M-Pesa statement or
 * the card terminal's report (paymentService.confirmPayment, which records
 * who and when). This is that to-do list. Cash is left out unless asked for —
 * the drawer count at shift close already reconciles it.
 */
export async function listUnconfirmedPayments(includeCash: boolean): Promise<UnconfirmedPaymentDto[]> {
  const payments = await prisma.payment.findMany({
    where: {
      confirmedAt: null,
      voidedAt: null,
      ...(includeCash ? {} : { method: { code: { in: ["MPESA", "CARD"] } } }),
    },
    include: {
      method: true,
      cashier: true,
      bill: { include: { tableSession: { include: { table: true } } } },
    },
    orderBy: { createdAt: "asc" },
    take: 500,
  });

  return payments.map((p) => ({
    paymentId: p.id,
    billId: p.billId,
    billNumber: p.bill.billNumber,
    tableNumber: p.bill.tableSession.table.number,
    methodCode: p.method.code as PaymentMethodCode,
    channel: p.channel,
    reference: p.reference,
    // What was actually received: handed over − change (see domain/paymentMath).
    amount: p.amount.minus(p.change).toString(),
    cashierId: p.cashierId,
    cashierName: p.cashier.name,
    createdAt: p.createdAt.toISOString(),
  }));
}
