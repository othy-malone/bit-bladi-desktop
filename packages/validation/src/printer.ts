import { z } from "zod";
import { PRINTER_TYPES } from "@bit-bladi/types";

export const createPrinterSchema = z.object({
  name: z.string().trim().min(1).max(80),
  type: z.enum(PRINTER_TYPES).default("ALL"),
  ip: z.string().trim().min(1).max(120),
  port: z.number().int().positive().max(65535).default(9100),
});

export const updatePrinterSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    type: z.enum(PRINTER_TYPES).optional(),
    ip: z.string().trim().min(1).max(120).optional(),
    port: z.number().int().positive().max(65535).optional(),
    isEnabled: z.boolean().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, { message: "No fields to update" });

export type CreatePrinterInput = z.infer<typeof createPrinterSchema>;
export type UpdatePrinterInput = z.infer<typeof updatePrinterSchema>;
