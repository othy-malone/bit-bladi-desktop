import { z } from "zod";
import { EXPENSE_PAYMENT_METHODS, PAYMENT_METHOD_CODES } from "@bit-bladi/types";

export const createExpenseCategorySchema = z.object({
  name: z.string().trim().min(1).max(60),
});

export const createExpenseSchema = z.object({
  amount: z.number().positive(),
  categoryId: z.string().uuid(),
  description: z.string().trim().min(1).max(300),
  paymentMethod: z.enum(EXPENSE_PAYMENT_METHODS),
  note: z.string().trim().max(500).optional(),
});

export const updateExpenseSchema = z.object({
  amount: z.number().positive().optional(),
  categoryId: z.string().uuid().optional(),
  description: z.string().trim().min(1).max(300).optional(),
  paymentMethod: z.enum(EXPENSE_PAYMENT_METHODS).optional(),
  note: z.string().trim().max(500).optional(),
});

export const voidExpenseSchema = z.object({
  reason: z.string().trim().min(3).max(300),
});

export const createWithdrawalSchema = z.object({
  amount: z.number().positive(),
  // Which of the 3 payment balances this was taken from (§ Payment
  // Balances) — required, no default, since silently guessing where the
  // money came from would corrupt that balance's figure.
  paymentMethod: z.enum(PAYMENT_METHOD_CODES),
  reason: z.string().trim().min(1).max(300),
  note: z.string().trim().max(500).optional(),
});

export const voidWithdrawalSchema = z.object({
  reason: z.string().trim().min(3).max(300),
});

export type CreateExpenseCategoryInput = z.infer<typeof createExpenseCategorySchema>;
export type CreateExpenseInput = z.infer<typeof createExpenseSchema>;
export type UpdateExpenseInput = z.infer<typeof updateExpenseSchema>;
export type VoidExpenseInput = z.infer<typeof voidExpenseSchema>;
export type CreateWithdrawalInput = z.infer<typeof createWithdrawalSchema>;
export type VoidWithdrawalInput = z.infer<typeof voidWithdrawalSchema>;
