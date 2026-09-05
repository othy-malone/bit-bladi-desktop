import { z } from "zod";

export const createTableSchema = z.object({
  number: z.string().trim().min(1).max(20),
  capacity: z.number().int().positive(),
  notes: z.string().trim().max(280).optional(),
});

export const updateTableSchema = z
  .object({
    capacity: z.number().int().positive().optional(),
    notes: z.string().trim().max(280).optional(),
    isActive: z.boolean().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, { message: "No fields to update" });

export type CreateTableInput = z.infer<typeof createTableSchema>;
export type UpdateTableInput = z.infer<typeof updateTableSchema>;
