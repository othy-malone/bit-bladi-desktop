import { z } from "zod";
import { DISCOUNT_TYPES } from "@bit-bladi/types";

export const applyDiscountSchema = z
  .object({
    type: z.enum(DISCOUNT_TYPES),
    value: z.number().positive(),
    reason: z.string().trim().min(1, "A reason is required").max(280),
  })
  .refine((data) => data.type !== "PERCENTAGE" || data.value <= 100, {
    message: "A percentage discount cannot exceed 100%",
    path: ["value"],
  });

export type ApplyDiscountInput = z.infer<typeof applyDiscountSchema>;
