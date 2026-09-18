import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { isSqlite } from "../lib/env.js";
import { withSerializableRetry } from "../lib/serializableRetry.js";
import { AppError } from "../lib/AppError.js";
import { recordAuditLog } from "./auditService.js";
import { emitBroadcast } from "../websocket/realtime.js";
import { printReceiptTicket } from "../printing/PrinterService.js";
import * as billRepository from "../repositories/billRepository.js";
import { findTableById } from "../repositories/tableRepository.js";
import { originalWaiter, toBillDto, toPaymentDto, toReceiptDto, toTableDto } from "./mappers.js";
import { getReceiptDocument } from "./documentService.js";
import { calculatePaymentSplit, isFullyPaid, netPaymentAmount, sumNetPayments } from "../domain/paymentMath.js";
import type { RecordPaymentInput } from "@bit-bladi/validation";
import type { RequestContext } from "./authService.js";

async function nextCounterValue(tx: Prisma.TransactionClient, key: string): Promise<number> {
  const counter = await tx.counter.update({ where: { key }, data: { value: { increment: 1 } } });
  return counter.value;
}

/**
 * Settles (fully or partially) a bill in one DB transaction (§29). An
 * `idempotencyKey` protects against a double-submit on a flaky connection
 * — replaying the same key returns the original payment instead of
 * charging twice. Overpayment (cash tendered above the balance) is
 * accepted and reported back as change, capped so the bill is never
 * "overpaid" internally. Printing and audit logging happen after commit,
 * same pattern as order/KOT creation.
 */
export async function recordPayment(input: RecordPaymentInput, cashierId: string, ctx: RequestContext) {
  const committed = await withSerializableRetry(() => prisma.$transaction(
    async (tx) => {
    if (input.idempotencyKey) {
      const existing = await tx.payment.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
      if (existing) {
        return { paymentId: existing.id, change: existing.change.toString(), isNewlyFullyPaid: false, replayed: true };
      }
    }

    const bill = await tx.bill.findUnique({
      where: { id: input.billId },
      include: { payments: true, orders: true, tableSession: { include: { table: true } } },
    });
    if (!bill) {
      throw AppError.notFound("Bill not found");
    }
    if (bill.status === "PAID") {
      throw AppError.conflict("This bill is already fully paid");
    }
    if (bill.status === "VOIDED") {
      throw AppError.conflict("This bill was voided — all of its orders were cancelled, nothing is owed");
    }
    if (!bill.tableSession.billPrintedAt) {
      throw AppError.conflict(
        "The bill must be printed for the customer before payment can be settled"
      );
    }

    const method = await tx.paymentMethod.findUnique({ where: { code: input.methodCode } });
    if (!method || !method.isEnabled) {
      throw AppError.badRequest(`Payment method ${input.methodCode} is not available`);
    }

    // What the bill has actually received so far (tendered − change).
    const amountPaidSoFar = sumNetPayments(bill.payments.filter((p) => !p.voidedAt));
    const balance = Number(bill.total) - amountPaidSoFar;
    if (balance <= 0) {
      throw AppError.conflict("This bill is already fully paid");
    }
    // Change only exists for cash: money sent over M-Pesa or charged to a
    // card can't be handed back across the counter, so a non-cash payment
    // may never exceed what is owed.
    if (method.code !== "CASH" && input.amount > balance + 0.005) {
      throw AppError.badRequest(
        `${method.label} payments can't be more than the balance of KES ${balance.toFixed(2)} — no change is given on ${method.label}`
      );
    }

    const { applied: appliedAmount, change } = calculatePaymentSplit(input.amount, balance);

    const payment = await tx.payment.create({
      data: {
        billId: bill.id,
        methodId: method.id,
        amount: input.amount,
        change,
        channel: input.channel,
        reference: input.reference,
        cashierId,
        idempotencyKey: input.idempotencyKey,
      },
    });

    const receiptNumber = await nextCounterValue(tx, "receipt_number");
    await tx.receipt.create({ data: { paymentId: payment.id, receiptNumber } });

    const isNewlyFullyPaid = isFullyPaid(amountPaidSoFar, appliedAmount, Number(bill.total));
    const orderIds = bill.orders.map((bo) => bo.orderId);

    if (isNewlyFullyPaid) {
      await tx.bill.update({ where: { id: bill.id }, data: { status: "PAID" } });
      await tx.order.updateMany({ where: { id: { in: orderIds } }, data: { status: "PAID" } });
      await tx.tableSession.update({ where: { id: bill.tableSessionId }, data: { closedAt: new Date() } });
      // Only a real table has a floor status to release. The ONLINE
      // pseudo-table is never OCCUPIED in the first place, and it may still
      // have other orders open — freeing "the table" would be meaningless at
      // best and misleading at worst.
      if (bill.tableSession.table.kind === "DINE_IN") {
        await tx.restaurantTable.update({
          where: { id: bill.tableSession.table.id },
          data: { status: "AVAILABLE" },
        });
      }
    } else {
      await tx.order.updateMany({ where: { id: { in: orderIds } }, data: { status: "PARTIALLY_PAID" } });
    }

    return { paymentId: payment.id, change: change.toString(), isNewlyFullyPaid, replayed: false };
    },
    // Read Committed (Postgres's default) lets two concurrent payments on
    // the same bill both read a stale balance before either commits,
    // risking a double-settlement race — Serializable closes that. Skipped
    // on SQLite, which doesn't support setting an isolation level and
    // already serializes all writes globally regardless.
    isSqlite ? undefined : { isolationLevel: "Serializable" }
  ));

  const payment = await prisma.payment.findUniqueOrThrow({
    where: { id: committed.paymentId },
    include: { method: true, cashier: true, receipt: true, voidedBy: true, confirmedBy: true },
  });

  if (!committed.replayed) {
    await recordAuditLog({
      userId: cashierId,
      action: "PAYMENT_CREATED",
      entityType: "Payment",
      entityId: payment.id,
      newValue: {
        // amount = what was actually received; the tendered/change split is kept alongside it.
        amount: netPaymentAmount(payment).toFixed(2),
        amountTendered: payment.amount.toString(),
        change: payment.change.toString(),
        methodCode: payment.method.code,
        channel: payment.channel,
        reference: payment.reference,
      },
      ip: ctx.ip,
      userAgent: ctx.userAgent,
    });

    // The same RECEIPT document the preview shows (documentService) — the
    // complete bill, and what this payment brought in.
    const printResult = await printReceiptTicket(await getReceiptDocument(payment.receipt!.id));

    await prisma.receipt.update({
      where: { id: payment.receipt!.id },
      data: printResult.success ? { printedAt: new Date() } : { printFailedAt: new Date() },
    });

    if (printResult.success) {
      await recordAuditLog({
        userId: cashierId,
        action: "RECEIPT_PRINTED",
        entityType: "Receipt",
        entityId: payment.receipt!.id,
        ip: ctx.ip,
        userAgent: ctx.userAgent,
      });
    }
  }

  const finalPayment = await prisma.payment.findUniqueOrThrow({
    where: { id: committed.paymentId },
    include: { method: true, cashier: true, receipt: true, voidedBy: true, confirmedBy: true },
  });
  const finalBill = await billRepository.findBillById(payment.billId);
  const table = await findTableById(finalBill!.tableSession.table.id);

  const billDto = toBillDto(finalBill!);
  const tableDto = toTableDto(table!);

  emitBroadcast("payment.completed", billDto);
  if (committed.isNewlyFullyPaid) {
    emitBroadcast("table.updated", tableDto);
  }

  return {
    payment: toPaymentDto(finalPayment),
    receipt: toReceiptDto(finalPayment.receipt!),
    bill: billDto,
    table: tableDto,
    change: committed.change,
  };
}

/**
 * Reverses a mistakenly-recorded payment (wrong amount/method entered,
 * duplicate, etc.) — Manager/Owner only (§ VOID_PAYMENT). Never deletes the
 * row (same audit-trail rule as Expense/CashWithdrawal void); the receipt
 * stays as an accurate record of what was actually printed at the time.
 *
 * The tricky part is reversing exactly what recordPayment did if this
 * payment (alone or combined with others) had fully settled the bill: the
 * bill goes back to OPEN, its orders back off PAID/PARTIALLY_PAID, and —
 * only if the bill had actually been closed out — the table reopens
 * (OCCUPIED) and the session's closedAt is cleared, so a corrected payment
 * can be recorded and the normal settlement flow closes it out again on
 * its own. This works regardless of *which* payment among several is
 * voided, or whether it was the specific one that tipped the bill into
 * PAID — the balance is always recomputed from every non-voided payment,
 * not from "was this the completing one".
 */
export async function voidPayment(paymentId: string, reason: string, actor: { id: string }, ctx: RequestContext) {
  const result = await withSerializableRetry(() =>
    prisma.$transaction(
      async (tx) => {
        const payment = await tx.payment.findUnique({
          where: { id: paymentId },
          include: {
            bill: { include: { payments: true, orders: true, tableSession: { include: { table: true } } } },
          },
        });
        if (!payment) {
          throw AppError.notFound("Payment not found");
        }
        if (payment.voidedAt) {
          throw AppError.conflict("This payment is already voided");
        }
        const bill = payment.bill;
        if (bill.status === "VOIDED") {
          throw AppError.conflict("This bill was voided — there's no settlement to reverse a payment against");
        }
        // A refund already asked for, approved or paid out against this
        // payment would be counted twice if the payment itself also vanished.
        const activeRefund = await tx.refundRequest.findFirst({
          where: { paymentId, status: { in: ["PENDING", "APPROVED", "COMPLETED"] } },
        });
        if (activeRefund) {
          throw AppError.conflict(
            `This payment has a ${activeRefund.status.toLowerCase()} refund on it — it can't also be voided`
          );
        }

        const voided = await tx.payment.update({
          where: { id: paymentId },
          data: { voidedAt: new Date(), voidedById: actor.id, voidReason: reason },
        });

        const remainingPaid = sumNetPayments(bill.payments.filter((p) => p.id !== paymentId && !p.voidedAt));
        const balance = Number(bill.total) - remainingPaid;
        const orderIds = bill.orders.map((bo) => bo.orderId);
        const wasFullyPaid = bill.status === "PAID";
        const stillFullyPaid = balance <= 0;

        if (wasFullyPaid && !stillFullyPaid) {
          const isDineIn = bill.tableSession.table.kind === "DINE_IN";
          // Reopening the table's old session must never create a second open
          // session if new customers are already seated there (the database
          // refuses that too — see the integrity_guards migration).
          //
          // Only a real table, though: the ONLINE pseudo-table is MEANT to
          // carry several open sessions at once, so its other live orders are
          // not "new customers at this table" and must not block a cashier
          // from correcting one order's payment. The database guard makes the
          // same distinction, for the same reason.
          const newerOpenSession = isDineIn
            ? await tx.tableSession.findFirst({
                where: { tableId: bill.tableSession.table.id, closedAt: null, id: { not: bill.tableSessionId } },
              })
            : null;
          if (newerOpenSession) {
            throw AppError.conflict(
              "This table already has new customers. Settle or clear that table first, then void this payment."
            );
          }
          await tx.bill.update({ where: { id: bill.id }, data: { status: "OPEN" } });
          await tx.order.updateMany({
            where: { id: { in: orderIds } },
            data: { status: remainingPaid > 0 ? "PARTIALLY_PAID" : "SERVED" },
          });
          await tx.tableSession.update({ where: { id: bill.tableSessionId }, data: { closedAt: null } });
          if (isDineIn) {
            await tx.restaurantTable.update({
              where: { id: bill.tableSession.table.id },
              data: { status: "OCCUPIED" },
            });
          }
        } else if (!wasFullyPaid) {
          // Was already OPEN (a partial payment being corrected) — orders
          // never left PARTIALLY_PAID/SERVED, only the paid-so-far figure
          // changes, which every reader already derives from non-voided
          // payments rather than a stored total.
          await tx.order.updateMany({
            where: { id: { in: orderIds } },
            data: { status: remainingPaid > 0 ? "PARTIALLY_PAID" : "SERVED" },
          });
        }

        return { voidedPaymentId: voided.id, reopened: wasFullyPaid && !stillFullyPaid };
      },
      isSqlite ? undefined : { isolationLevel: "Serializable" }
    )
  );

  const finalPayment = await prisma.payment.findUniqueOrThrow({
    where: { id: result.voidedPaymentId },
    include: { method: true, cashier: true, receipt: true, voidedBy: true, confirmedBy: true },
  });
  const finalBill = await billRepository.findBillById(finalPayment.billId);
  const table = await findTableById(finalBill!.tableSession.table.id);

  await recordAuditLog({
    userId: actor.id,
    action: "PAYMENT_VOIDED",
    entityType: "Payment",
    entityId: finalPayment.id,
    oldValue: {
      amount: netPaymentAmount(finalPayment).toFixed(2),
      amountTendered: finalPayment.amount.toString(),
      change: finalPayment.change.toString(),
      methodCode: finalPayment.method.code,
    },
    newValue: { reason },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  const billDto = toBillDto(finalBill!);
  const tableDto = toTableDto(table!);

  emitBroadcast("payment.voided", billDto);
  if (result.reopened) {
    emitBroadcast("table.updated", tableDto);
  }

  return { payment: toPaymentDto(finalPayment), bill: billDto, table: tableDto };
}

/**
 * Marks that a recorded payment's money really arrived — the M-Pesa line is
 * on the statement, the card slip matches, the cash is in the drawer. This
 * is a separate act from recording it, by a different person: whoever
 * recorded a payment can never also confirm it, or the confirmation would
 * prove nothing. Nothing about the payment's amount or method changes.
 */
export async function confirmPayment(paymentId: string, actor: { id: string }, ctx: RequestContext) {
  const payment = await prisma.payment.findUnique({
    where: { id: paymentId },
    include: {
      method: true,
      cashier: true,
      confirmedBy: true,
      bill: {
        include: {
          tableSession: { include: { table: true } },
          orders: { include: { order: { include: { waiter: true } } } },
        },
      },
    },
  });
  if (!payment) {
    throw AppError.notFound("Payment not found");
  }
  if (payment.voidedAt) {
    throw AppError.conflict("A voided payment can't be confirmed");
  }
  if (payment.confirmedAt) {
    throw AppError.conflict(`This payment was already confirmed by ${payment.confirmedBy?.name ?? "someone"}`);
  }
  if (payment.cashierId === actor.id) {
    throw AppError.forbidden(
      "You recorded this payment, so you can't also confirm it — another cashier or a manager has to"
    );
  }

  let updated;
  try {
    updated = await prisma.payment.update({
      // confirmedAt: null makes two people confirming at once a clean 409, not a silent overwrite.
      where: { id: paymentId, confirmedAt: null },
      data: { confirmedById: actor.id, confirmedAt: new Date() },
      include: { method: true, cashier: true, receipt: true, voidedBy: true, confirmedBy: true },
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2025") {
      throw AppError.conflict("This payment was already confirmed");
    }
    throw err;
  }

  const waiter = originalWaiter(payment.bill.orders);
  await recordAuditLog({
    userId: actor.id,
    action: "PAYMENT_CONFIRMED",
    entityType: "Payment",
    entityId: payment.id,
    newValue: {
      billNumber: payment.bill.billNumber,
      tableNumber: payment.bill.tableSession.table.number,
      waiter: waiter?.name ?? null,
      recordedBy: payment.cashier.name,
      methodCode: payment.method.code,
      channel: payment.channel,
      reference: payment.reference,
      amount: netPaymentAmount(payment).toFixed(2),
    },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  emitBroadcast("payment.confirmed", { paymentId: payment.id, billId: payment.billId });
  return toPaymentDto(updated);
}
