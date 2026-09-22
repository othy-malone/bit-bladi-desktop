import { z } from "zod";

export const openShiftSchema = z.object({
  openingCash: z.number().min(0),
});

export const closeShiftSchema = z.object({
  cashCounted: z.number().min(0),
  // What actually arrived on the non-cash rails. Optional so the existing
  // cash-only close request stays valid exactly as it is today.
  mpesaPaybillCounted: z.number().min(0).optional(),
  mpesaSendMoneyCounted: z.number().min(0).optional(),
  mpesaPochiCounted: z.number().min(0).optional(),
  mpesaOnlineCounted: z.number().min(0).optional(),
  cardCounted: z.number().min(0).optional(),
});

export const overrideCloseShiftSchema = z.object({
  cashCounted: z.number().min(0).optional(),
  // The manager can enter (or correct) what arrived on the non-cash rails
  // too — anything left out falls back to what the cashier last entered
  // when they tried to close, so a forced close never loses a known gap.
  mpesaPaybillCounted: z.number().min(0).optional(),
  mpesaSendMoneyCounted: z.number().min(0).optional(),
  mpesaPochiCounted: z.number().min(0).optional(),
  mpesaOnlineCounted: z.number().min(0).optional(),
  cardCounted: z.number().min(0).optional(),
  reason: z.string().trim().min(3).max(300),
});

export type OpenShiftInput = z.infer<typeof openShiftSchema>;
export type CloseShiftInput = z.infer<typeof closeShiftSchema>;
export type OverrideCloseShiftInput = z.infer<typeof overrideCloseShiftSchema>;
