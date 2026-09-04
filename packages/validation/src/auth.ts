import { z } from "zod";

/** 4 digits — fast to type on a touchscreen, and staff are expected to know it by heart. */
export const pinSchema = z.string().regex(/^\d{4}$/, "PIN must be exactly 4 digits");

export const loginSchema = z.object({
  pin: pinSchema,
});

export type LoginInput = z.infer<typeof loginSchema>;
