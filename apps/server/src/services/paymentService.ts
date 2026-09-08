import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { isSqlite } from "../lib/env.js";
import { withSerializableRetry } from "../lib/serializableRetry.js";
import { AppError } from "../lib/AppError.js";
import { recordAuditLog } from "./auditService.js";
import { emitBroadcast } from "../websocket/realtime.js";
import { printReceiptTicket } from "../printing/PrinterService.js";
import * as billRepository from "../repositories/billRepository.js";
import { findTableById } from "../repositories/tableRepository.js";
import { toBillDto, toPaymentDto, toReceiptDto, toTableDto } from "./mappers.js";
import { aggregateReceiptLines, summarizeBillOrders } from "./receiptLines.js";
import { calculatePaymentSplit, isFullyPaid } from "../domain/paymentMath.js";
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

    const amountPaidSoFar = bill.payments
      .filter((p) => !p.voidedAt)
      .reduce((sum, p) => sum + Number(p.amount), 0);
    const balance = Number(bill.total) - amountPaidSoFar;
    if (balance <= 0) {
      throw AppError.conflict("This bill is already fully paid");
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
      await tx.restaurantTable.update({
        where: { id: bill.tableSession.table.id },
        data: { status: "AVAILABLE" },
      });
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
    include: { method: true, cashier: true, receipt: true },
  });
  const bill = await billRepository.findBillById(payment.billId);

  if (!committed.replayed) {
    await recordAuditLog({
      userId: cashierId,
      action: "PAYMENT_CREATED",
      entityType: "Payment",
      entityId: payment.id,
      newValue: {
        amount: payment.amount.toString(),
        methodCode: payment.method.code,
        channel: payment.channel,
        reference: payment.reference,
      },
      ip: ctx.ip,
      userAgent: ctx.userAgent,
    });

    const { orderNumbers, subtotal, discountTotal } = summarizeBillOrders(bill!.orders);
    const printResult = await printReceiptTicket({
      receiptNumber: payment.receipt!.receiptNumber,
      orderNumbers,
      tableNumber: bill!.tableSession.table.number,
      waiterName: bill!.orders[0]?.order.waiter.name ?? "-",
      cashierName: payment.cashier.name,
      methodLabel: payment.channel ?? payment.method.label,
      reference: payment.reference,
      createdAt: payment.createdAt,
      lines: aggregateReceiptLines(bill!),
      subtotal,
      discountTotal,
      billTotal: bill!.total.toString(),
      amountPaid: payment.amount.toString(),
      change: payment.change.toString(),
    });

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
    include: { method: true, cashier: true, receipt: true },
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
