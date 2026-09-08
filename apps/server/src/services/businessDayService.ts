import { prisma } from "../lib/prisma.js";
import { isSqlite } from "../lib/env.js";
import { withSerializableRetry } from "../lib/serializableRetry.js";
import { AppError } from "../lib/AppError.js";
import * as businessDayRepository from "../repositories/businessDayRepository.js";
import { recordAuditLog } from "./auditService.js";
import { createBackupSafely } from "./backupService.js";
import { computeCashWindow } from "./financeAnalyticsService.js";
import { toBusinessDayDto } from "./mappers.js";
import type { RequestContext } from "./authService.js";
import type { PaymentMethodCode } from "@bit-bladi/types";

export async function getCurrent() {
  const day = await businessDayRepository.findCurrent();
  return day ? toBusinessDayDto(day) : null;
}

export async function getById(id: string) {
  const day = await businessDayRepository.findById(id);
  if (!day) {
    throw AppError.notFound("Business day not found");
  }
  return toBusinessDayDto(day);
}

/** §19: exactly one business day may be open at a time — orders can't be taken without one (see orderService). */
export async function open(ownerId: string, ctx: RequestContext, openingCash = 0) {
  // Check-then-create inside one transaction, same race guard as
  // shiftService.open — a double-click can no longer open two business
  // days at once. See that function's comment for the SQLite/Postgres
  // isolation-level rationale.
  const day = await withSerializableRetry(() => prisma.$transaction(
    async (tx) => {
      const existing = await tx.businessDay.findFirst({ where: { isClosed: false } });
      if (existing) {
        throw AppError.conflict("A business day is already open");
      }
      return tx.businessDay.create({
        data: { openedById: ownerId, openingCash },
        include: { openedBy: true, closedBy: true },
      });
    },
    isSqlite ? undefined : { isolationLevel: "Serializable" }
  ));
  await recordAuditLog({
    userId: ownerId,
    action: "BUSINESS_DAY_OPENED",
    entityType: "BusinessDay",
    entityId: day.id,
    newValue: { openingCash },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });
  return toBusinessDayDto(day);
}

export async function close(managerId: string, ctx: RequestContext, actualCashCounted: number | null = null) {
  const day = await businessDayRepository.findCurrent();
  if (!day) {
    throw AppError.conflict("No business day is currently open");
  }

  const closingAt = new Date();

  const payments = await prisma.payment.findMany({
    where: { createdAt: { gte: day.openedAt, lte: closingAt }, voidedAt: null },
    include: { method: true },
  });

  const totals: Record<PaymentMethodCode, number> = { CASH: 0, MPESA: 0, CARD: 0 };
  for (const payment of payments) {
    const code = payment.method.code as PaymentMethodCode;
    totals[code] += Number(payment.amount);
  }
  const grandTotal = totals.CASH + totals.MPESA + totals.CARD;

  const cashWindow = await computeCashWindow(day, closingAt);
  const cashDifference = actualCashCounted !== null ? actualCashCounted - cashWindow.expectedCash : null;

  const updated = await businessDayRepository.close(day.id, managerId, closingAt, {
    cashTotal: totals.CASH,
    mpesaTotal: totals.MPESA,
    cardTotal: totals.CARD,
    grandTotal,
    expectedCash: cashWindow.expectedCash,
    actualCashCounted,
    cashDifference,
  });

  await recordAuditLog({
    userId: managerId,
    action: "BUSINESS_DAY_CLOSED",
    entityType: "BusinessDay",
    entityId: day.id,
    newValue: { ...totals, expectedCash: cashWindow.expectedCash, actualCashCounted, cashDifference },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  // Business-day close is the natural end-of-day checkpoint — the closest
  // thing this always-on server has to a "quiet moment" — so this is where
  // an automatic backup fires. Not awaited: a slow or failing backup must
  // never delay or break the close response the cashier/manager is waiting on.
  void createBackupSafely();

  return toBusinessDayDto(updated);
}
