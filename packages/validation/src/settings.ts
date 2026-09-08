import { z } from "zod";

/**
 * A manager only ever fills in some of this at a time (e.g. just the phone
 * number), so every field is optional here — settingsService.updateSettings
 * merges whatever's provided onto the existing singleton row rather than
 * requiring the whole record every time.
 */
export const updateSettingsSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  phone: z.string().trim().max(40).optional(),
  address: z.string().trim().max(200).optional(),
  hours: z.record(z.string(), z.string().max(60)).optional(),
  socials: z.record(z.string(), z.string().max(200)).optional(),
});

export type UpdateSettingsInput = z.infer<typeof updateSettingsSchema>;
