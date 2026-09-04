import { z } from "zod";

export const openShiftSchema = z.object({
  openingCash: z.number().min(0),
});

export const closeShiftSchema = z.object({
  cashCounted: z.number().min(0),
});

export const overrideCloseShiftSchema = z.object({
  cashCounted: z.number().min(0).optional(),
  reason: z.string().trim().min(3).max(300),
});

export type OpenShiftInput = z.infer<typeof openShiftSchema>;
export type CloseShiftInput = z.infer<typeof closeShiftSchema>;
export type OverrideCloseShiftInput = z.infer<typeof overrideCloseShiftSchema>;
