import { z } from "zod";
import { MAX_ORDER_ITEM_QUANTITY } from "@bit-bladi/types";

export const orderItemInputSchema = z.object({
  menuItemId: z.string().uuid(),
  // 1–99 per line (production hardening M1): a mistyped 1000 no longer
  // becomes a real order, bill and stock deduction. The cart applies the same limit.
  quantity: z
    .number()
    .int()
    .positive()
    .max(MAX_ORDER_ITEM_QUANTITY, `At most ${MAX_ORDER_ITEM_QUANTITY} of one item per order`),
  notes: z.string().trim().max(280).optional(),
});

export const createOrderSchema = z.object({
  tableId: z.string().uuid(),
  items: z.array(orderItemInputSchema).min(1, "An order needs at least one item"),
  notes: z.string().trim().max(280).optional(),
  // Mirrors recordPaymentSchema's idempotencyKey — protects "Send Order"
  // against a double-click, a flaky-connection retry, or the client
  // replaying the same request (see orderService.createAndSendOrder).
  idempotencyKey: z.string().min(1).optional(),
});

export type OrderItemInput = z.infer<typeof orderItemInputSchema>;
export type CreateOrderInput = z.infer<typeof createOrderSchema>;
