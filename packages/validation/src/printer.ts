import { z } from "zod";
import { PRINTER_CONNECTION_TYPES, PRINTER_TYPES } from "@bit-bladi/types";

export const createPrinterSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    type: z.enum(PRINTER_TYPES).default("ALL"),
    connectionType: z.enum(PRINTER_CONNECTION_TYPES).default("NETWORK"),
    ip: z.string().trim().min(1).max(120).optional(),
    port: z.number().int().positive().max(65535).default(9100),
    windowsPrinterName: z.string().trim().min(1).max(200).optional(),
  })
  .refine((data) => data.connectionType !== "NETWORK" || !!data.ip, {
    message: "An IP address is required for a network printer",
    path: ["ip"],
  })
  .refine((data) => data.connectionType !== "WINDOWS" || !!data.windowsPrinterName, {
    message: "The exact Windows printer name is required for a Windows-installed printer",
    path: ["windowsPrinterName"],
  });

export const updatePrinterSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    type: z.enum(PRINTER_TYPES).optional(),
    connectionType: z.enum(PRINTER_CONNECTION_TYPES).optional(),
    ip: z.string().trim().min(1).max(120).optional(),
    port: z.number().int().positive().max(65535).optional(),
    windowsPrinterName: z.string().trim().min(1).max(200).optional(),
    isEnabled: z.boolean().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, { message: "No fields to update" });

export type CreatePrinterInput = z.infer<typeof createPrinterSchema>;
export type UpdatePrinterInput = z.infer<typeof updatePrinterSchema>;
