import { z } from "zod";

/** A full folder path: C:\..., D:/..., \\server\share\... or /mnt/... — never a relative guess. */
const ABSOLUTE_FOLDER = /^([A-Za-z]:[\\/]|\\\\[^\\]+\\|\/)/;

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
  kotShowLogo: z.boolean().optional(),
  receiptPriceMode: z.enum(["LINE_TOTAL", "UNIT_PRICE"]).optional(),
  // Where every backup is also copied (a USB drive, network share or
  // cloud-synced folder). "" turns the extra copy off.
  backupCopyDir: z
    .string()
    .trim()
    .max(260)
    .refine((v) => v === "" || ABSOLUTE_FOLDER.test(v), {
      message: "Enter a full folder path, for example E:\\BitBladiBackups",
    })
    .optional(),
  idleLogoutMinutes: z.number().int().min(1).max(240).optional(),
  businessDayWarnHours: z.number().int().min(1).max(72).optional(),
});

export type UpdateSettingsInput = z.infer<typeof updateSettingsSchema>;
