import { z } from "zod";
import { DISCOUNT_TYPES } from "@bit-bladi/types";

export const applyDiscountSchema = z.object({
  type: z.enum(DISCOUNT_TYPES),
  value: z.number().positive(),
  reason: z.string().trim().min(1, "A reason is required").max(280),
});

export type ApplyDiscountInput = z.infer<typeof applyDiscountSchema>;
