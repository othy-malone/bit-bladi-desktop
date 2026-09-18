import { prisma } from "../lib/prisma.js";
import { isSqlite } from "../lib/env.js";
import { withSerializableRetry } from "../lib/serializableRetry.js";
import { AppError } from "../lib/AppError.js";
import * as businessDayRepository from "../repositories/businessDayRepository.js";
import { recordAuditLog } from "./auditService.js";
import { createBackupSafely } from "./backupService.js";
import { computeCashWindow } from "./financeAnalyticsService.js";
import { moneyReceivedByMethod } from "./paymentTotals.js";
import { toBusinessDayDto } from "./mappers.js";
import type { RequestContext } from "./authService.js";
import type { BusinessDayStatusDto, PaymentMethodCode } from "@bit-bladi/types";

export async function getCurrent() {
  const day = await businessDayRepository.findCurrent();
  return day ? toBusinessDayDto(day) : null;
}

/**
 * What every screen shows (production hardening H1): whether a business day
 * is open, since when, and whether it has been open longer than Settings →
 * businessDayWarnHours. Nothing is ever closed automatically — closing counts
 * the cash, which needs a person.
 */
export async function getStatus(): Promise<BusinessDayStatusDto> {
  const [day, settings] = await Promise.all([
    businessDayRepository.findCurrent(),
    prisma.restaurantSettings.findUnique({ where: { id: "default" } }),
  ]);
  const warnAfterHours = settings?.businessDayWarnHours ?? 18;
  if (!day) {
    return { isOpen: false, openedAt: null, openedByName: null, hoursOpen: null, warnAfterHours, isOverdue: false };
  }
  const hoursOpen = (Date.now() - day.openedAt.getTime()) / 3_600_000;
  return {
    isOpen: true,
    openedAt: day.openedAt.toISOString(),
    openedByName: day.openedBy.name,
    hoursOpen: Math.round(hoursOpen * 10) / 10,
    warnAfterHours,
    isOverdue: hoursOpen > warnAfterHours,
  };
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

  // Money actually received per method: tendered − change, less completed
  // refunds — the same figures the cash window below and every report use.
  const money = await moneyReceivedByMethod({ gte: day.openedAt, lte: closingAt });
  const totals: Record<PaymentMethodCode, number> = {
    CASH: money.CASH.net,
    MPESA: money.MPESA.net,
    CARD: money.CARD.net,
    // Real revenue, recorded beside the three drawer rails but never part
    // of expectedCash below — this money was collected by the delivery
    // platform and never passed through the restaurant's cash.
    ONLINE: money.ONLINE.net,
  };
  const grandTotal = money.total.net;

  const cashWindow = await computeCashWindow(day, closingAt);
  const cashDifference = actualCashCounted !== null ? actualCashCounted - cashWindow.expectedCash : null;

  const updated = await businessDayRepository.close(day.id, managerId, closingAt, {
    cashTotal: totals.CASH,
    mpesaTotal: totals.MPESA,
    cardTotal: totals.CARD,
    onlineTotal: totals.ONLINE,
    grandTotal,
    expectedCash: cashWindow.expectedCash,
    actualCashCounted,
    cashDifference,
  });

  if (!updated) {
    throw AppError.conflict("This business day has already been closed.");
  }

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
  void createBackupSafely("DAY_CLOSE");

  return toBusinessDayDto(updated);
}
