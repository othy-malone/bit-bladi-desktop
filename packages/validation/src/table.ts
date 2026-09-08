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

// `reason` is only ever required when the client is declaring "yes, I know
// this is a reprint" -- the actual authority on whether this really is a
// reprint (and therefore whether a reason is mandatory) is the server's own
// TableSession.billPrintedAt, checked again in tableService.printBill; this
// schema only rejects the obviously-invalid shape (claiming reprint with no
// reason) before that.
export const printBillSchema = z
  .object({
    reprint: z.boolean().optional(),
    reason: z.string().trim().min(3).max(300).optional(),
  })
  .refine((data) => !data.reprint || !!data.reason, {
    message: "Please provide a reason for reprinting the bill",
    path: ["reason"],
  });

export type CreateTableInput = z.infer<typeof createTableSchema>;
export type UpdateTableInput = z.infer<typeof updateTableSchema>;
export type PrintBillInput = z.infer<typeof printBillSchema>;
