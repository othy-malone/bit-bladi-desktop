import type { Request, Response } from "express";
import * as expenseService from "../services/expenseService.js";
import type { CreateExpenseCategoryInput, CreateExpenseInput, UpdateExpenseInput, VoidExpenseInput } from "@bit-bladi/validation";

function requestContext(req: Request) {
  return { ip: req.ip, userAgent: req.headers["user-agent"] };
}

function parseDateQuery(value: unknown): Date | undefined {
  if (typeof value !== "string" || !value) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

export async function listCategoriesHandler(_req: Request, res: Response) {
  res.json({ data: await expenseService.listCategories() });
}

export async function createCategoryHandler(req: Request, res: Response) {
  const { name } = req.body as CreateExpenseCategoryInput;
  const category = await expenseService.createCategory(name, req.user!, requestContext(req));
  res.status(201).json({ data: category });
}

export async function listExpensesHandler(req: Request, res: Response) {
  const data = await expenseService.listExpenses({
    from: parseDateQuery(req.query.from),
    to: parseDateQuery(req.query.to),
    categoryId: typeof req.query.categoryId === "string" ? req.query.categoryId : undefined,
  });
  res.json({ data });
}

export async function createExpenseHandler(req: Request, res: Response) {
  const expense = await expenseService.createExpense(req.body as CreateExpenseInput, req.user!, requestContext(req));
  res.status(201).json({ data: expense });
}

export async function updateExpenseHandler(req: Request, res: Response) {
  const expense = await expenseService.updateExpense(
    req.params.id!,
    req.body as UpdateExpenseInput,
    req.user!,
    requestContext(req)
  );
  res.json({ data: expense });
}

export async function voidExpenseHandler(req: Request, res: Response) {
  const { reason } = req.body as VoidExpenseInput;
  const expense = await expenseService.voidExpense(req.params.id!, reason, req.user!, requestContext(req));
  res.json({ data: expense });
}
