import { prisma } from "../lib/prisma.js";
import { AppError } from "../lib/AppError.js";
import * as businessDayRepository from "../repositories/businessDayRepository.js";
import { recordAuditLog } from "./auditService.js";
import { toExpenseCategoryDto, toExpenseDto } from "./mappers.js";
import type { RequestContext } from "./authService.js";
import type { CreateExpenseInput, UpdateExpenseInput } from "@bit-bladi/validation";
import type { ExpenseCategoryDto, ExpenseDto } from "@bit-bladi/types";

const DEFAULT_CATEGORIES = [
  "Electricity",
  "Water",
  "Gas",
  "Transport",
  "Supplies",
  "Cleaning",
  "Repairs",
  "Staff Advance",
  "Supplier Payment",
  "Rent",
  "Other",
];

/** Idempotent — safe to call on every server start (mirrors firstRunSeed's upsert style). */
export async function ensureDefaultCategories(): Promise<void> {
  for (const name of DEFAULT_CATEGORIES) {
    await prisma.expenseCategory.upsert({
      where: { name },
      update: {},
      create: { name, isDefault: true },
    });
  }
}

const expenseInclude = { category: true, recordedBy: true, voidedBy: true } as const;

export async function listCategories(): Promise<ExpenseCategoryDto[]> {
  const categories = await prisma.expenseCategory.findMany({
    where: { isActive: true },
    orderBy: [{ isDefault: "desc" }, { name: "asc" }],
  });
  return categories.map(toExpenseCategoryDto);
}

export async function createCategory(name: string, actor: { id: string }, ctx: RequestContext): Promise<ExpenseCategoryDto> {
  const existing = await prisma.expenseCategory.findUnique({ where: { name } });
  if (existing) {
    if (existing.isActive) return toExpenseCategoryDto(existing);
    const reactivated = await prisma.expenseCategory.update({ where: { id: existing.id }, data: { isActive: true } });
    return toExpenseCategoryDto(reactivated);
  }

  const category = await prisma.expenseCategory.create({ data: { name } });
  await recordAuditLog({
    userId: actor.id,
    action: "EXPENSE_CATEGORY_CREATED",
    entityType: "ExpenseCategory",
    entityId: category.id,
    newValue: { name },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });
  return toExpenseCategoryDto(category);
}

export interface ExpenseFilters {
  from?: Date;
  to?: Date;
  categoryId?: string;
}

export async function listExpenses(filters: ExpenseFilters): Promise<ExpenseDto[]> {
  const expenses = await prisma.expense.findMany({
    where: {
      categoryId: filters.categoryId,
      createdAt: {
        gte: filters.from,
        lt: filters.to,
      },
    },
    include: expenseInclude,
    orderBy: { createdAt: "desc" },
  });
  return expenses.map(toExpenseDto);
}

/** Auto-attached to whichever business day is open right now (null if none) — §9 "expenses are recorded automatically". */
export async function createExpense(
  input: CreateExpenseInput,
  actor: { id: string },
  ctx: RequestContext
): Promise<ExpenseDto> {
  const category = await prisma.expenseCategory.findUnique({ where: { id: input.categoryId } });
  if (!category || !category.isActive) {
    throw AppError.badRequest("Unknown expense category");
  }

  const currentDay = await businessDayRepository.findCurrent();

  const expense = await prisma.expense.create({
    data: {
      amount: input.amount,
      categoryId: input.categoryId,
      description: input.description,
      paymentMethod: input.paymentMethod,
      note: input.note,
      businessDayId: currentDay?.id ?? null,
      recordedById: actor.id,
    },
    include: expenseInclude,
  });

  await recordAuditLog({
    userId: actor.id,
    action: "EXPENSE_RECORDED",
    entityType: "Expense",
    entityId: expense.id,
    newValue: { amount: input.amount, category: category.name, paymentMethod: input.paymentMethod },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  return toExpenseDto(expense);
}

async function findExpenseOrThrow(id: string) {
  const expense = await prisma.expense.findUnique({ where: { id }, include: expenseInclude });
  if (!expense) {
    throw AppError.notFound("Expense not found");
  }
  return expense;
}

/** A manager correcting a mistake — never touches businessDayId/recordedBy, and always leaves an audit trail of what changed. */
export async function updateExpense(
  id: string,
  input: UpdateExpenseInput,
  actor: { id: string },
  ctx: RequestContext
): Promise<ExpenseDto> {
  const existing = await findExpenseOrThrow(id);
  if (existing.voidedAt) {
    throw AppError.conflict("Cannot edit a voided expense");
  }
  if (input.categoryId) {
    const category = await prisma.expenseCategory.findUnique({ where: { id: input.categoryId } });
    if (!category || !category.isActive) {
      throw AppError.badRequest("Unknown expense category");
    }
  }

  const updated = await prisma.expense.update({
    where: { id },
    data: {
      amount: input.amount,
      categoryId: input.categoryId,
      description: input.description,
      paymentMethod: input.paymentMethod,
      note: input.note,
    },
    include: expenseInclude,
  });

  await recordAuditLog({
    userId: actor.id,
    action: "EXPENSE_EDITED",
    entityType: "Expense",
    entityId: id,
    oldValue: toExpenseDto(existing),
    newValue: toExpenseDto(updated),
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  return toExpenseDto(updated);
}

/** Never a hard delete — voiding preserves the record with who/why (§10 audit rule). */
export async function voidExpense(id: string, reason: string, actor: { id: string }, ctx: RequestContext): Promise<ExpenseDto> {
  const existing = await findExpenseOrThrow(id);
  if (existing.voidedAt) {
    throw AppError.conflict("This expense is already voided");
  }

  const updated = await prisma.expense.update({
    where: { id },
    data: { voidedAt: new Date(), voidedById: actor.id, voidReason: reason },
    include: expenseInclude,
  });

  await recordAuditLog({
    userId: actor.id,
    action: "EXPENSE_VOIDED",
    entityType: "Expense",
    entityId: id,
    oldValue: toExpenseDto(existing),
    newValue: { reason },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  return toExpenseDto(updated);
}
