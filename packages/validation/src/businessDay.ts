import { z } from "zod";

/** Both optional — an owner can still just tap "Open"/"Close" with no cash figure entered, same as before this feature existed. */
export const openBusinessDaySchema = z.object({
  openingCash: z.number().min(0).optional(),
});

export const closeBusinessDaySchema = z.object({
  actualCashCounted: z.number().min(0).optional(),
});

export type OpenBusinessDayInput = z.infer<typeof openBusinessDaySchema>;
export type CloseBusinessDayInput = z.infer<typeof closeBusinessDaySchema>;
