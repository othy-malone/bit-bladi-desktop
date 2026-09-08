import { prisma } from "../lib/prisma.js";
import { AppError } from "../lib/AppError.js";
import * as businessDayRepository from "../repositories/businessDayRepository.js";
import { recordAuditLog } from "./auditService.js";
import { toCashWithdrawalDto } from "./mappers.js";
import type { RequestContext } from "./authService.js";
import type { CreateWithdrawalInput } from "@bit-bladi/validation";
import type { CashWithdrawalDto } from "@bit-bladi/types";

const withdrawalInclude = { recordedBy: true, voidedBy: true } as const;

export interface WithdrawalFilters {
  from?: Date;
  to?: Date;
}

export async function listWithdrawals(filters: WithdrawalFilters): Promise<CashWithdrawalDto[]> {
  const withdrawals = await prisma.cashWithdrawal.findMany({
    where: { createdAt: { gte: filters.from, lt: filters.to } },
    include: withdrawalInclude,
    orderBy: { createdAt: "desc" },
  });
  return withdrawals.map(toCashWithdrawalDto);
}

/**
 * Auto-attached to whichever business day is open right now (null if none)
 * — same convention as expenseService.createExpense (§9). Every withdrawal
 * creates a permanent record; there is no path that reduces cash without
 * one (§3 "the system must never silently reduce the cash balance").
 */
export async function createWithdrawal(
  input: CreateWithdrawalInput,
  actor: { id: string },
  ctx: RequestContext
): Promise<CashWithdrawalDto> {
  const currentDay = await businessDayRepository.findCurrent();

  const withdrawal = await prisma.cashWithdrawal.create({
    data: {
      amount: input.amount,
      paymentMethod: input.paymentMethod,
      reason: input.reason,
      note: input.note,
      businessDayId: currentDay?.id ?? null,
      recordedById: actor.id,
    },
    include: withdrawalInclude,
  });

  await recordAuditLog({
    userId: actor.id,
    action: "CASH_WITHDRAWAL_RECORDED",
    entityType: "CashWithdrawal",
    entityId: withdrawal.id,
    newValue: { amount: input.amount, paymentMethod: input.paymentMethod, reason: input.reason },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  return toCashWithdrawalDto(withdrawal);
}

async function findWithdrawalOrThrow(id: string) {
  const withdrawal = await prisma.cashWithdrawal.findUnique({ where: { id }, include: withdrawalInclude });
  if (!withdrawal) {
    throw AppError.notFound("Cash withdrawal not found");
  }
  return withdrawal;
}

export async function voidWithdrawal(
  id: string,
  reason: string,
  actor: { id: string },
  ctx: RequestContext
): Promise<CashWithdrawalDto> {
  const existing = await findWithdrawalOrThrow(id);
  if (existing.voidedAt) {
    throw AppError.conflict("This withdrawal is already voided");
  }

  const updated = await prisma.cashWithdrawal.update({
    where: { id },
    data: { voidedAt: new Date(), voidedById: actor.id, voidReason: reason },
    include: withdrawalInclude,
  });

  await recordAuditLog({
    userId: actor.id,
    action: "CASH_WITHDRAWAL_VOIDED",
    entityType: "CashWithdrawal",
    entityId: id,
    oldValue: toCashWithdrawalDto(existing),
    newValue: { reason },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  return toCashWithdrawalDto(updated);
}
