import { z } from "zod";
import { PAYMENT_METHOD_CODES } from "@bit-bladi/types";

export const createBillSchema = z.object({
  tableId: z.string().uuid(),
});

export const recordPaymentSchema = z
  .object({
    billId: z.string().uuid(),
    methodCode: z.enum(PAYMENT_METHOD_CODES),
    // Which specific button the cashier tapped (e.g. "M-Pesa Paybill" vs
    // "M-Pesa Pochi la Biashara") — display/reconciliation only, methodCode
    // is still what reporting groups by.
    channel: z.string().min(1).max(60).optional(),
    reference: z.string().min(1).max(60).optional(),
    amount: z.number().positive(),
    idempotencyKey: z.string().min(1).optional(),
  })
  .refine((data) => data.methodCode !== "MPESA" || !!data.reference, {
    message: "An M-Pesa reference code is required for M-Pesa payments",
    path: ["reference"],
  });

export const voidPaymentSchema = z.object({
  reason: z.string().trim().min(3).max(300),
});

export type CreateBillInput = z.infer<typeof createBillSchema>;
export type RecordPaymentInput = z.infer<typeof recordPaymentSchema>;
export type VoidPaymentInput = z.infer<typeof voidPaymentSchema>;
