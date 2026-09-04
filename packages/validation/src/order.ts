import { z } from "zod";

export const orderItemInputSchema = z.object({
  menuItemId: z.string().uuid(),
  quantity: z.number().int().positive(),
  notes: z.string().trim().max(280).optional(),
});

export const createOrderSchema = z.object({
  tableId: z.string().uuid(),
  items: z.array(orderItemInputSchema).min(1, "An order needs at least one item"),
  notes: z.string().trim().max(280).optional(),
});

export type OrderItemInput = z.infer<typeof orderItemInputSchema>;
export type CreateOrderInput = z.infer<typeof createOrderSchema>;
