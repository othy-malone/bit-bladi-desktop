import { z } from "zod";
import { MAX_ORDER_ITEM_QUANTITY } from "@bit-bladi/types";

/**
 * Optional online-order customer details, captured on the session itself.
 * Every field is optional by design (§ "do not force a complicated
 * customer-management system"): an online order with no name still goes
 * through, exactly as a walk-in table does. Empty strings are normalised
 * away so a blank box never stores "".
 */
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => (v ? v : undefined));

export const onlineOrderDetailsSchema = z.object({
  customerName: optionalText(120),
  customerPhone: optionalText(40),
  deliveryAddress: optionalText(280),
  riderInfo: optionalText(120),
  deliveryNotes: optionalText(280),
});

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

/**
 * An order names its target exactly one of three ways (§ Online ordering,
 * 2026-09-18):
 *
 *   tableId        a dine-in table — unchanged, and still what every
 *                  existing client sends. A takeaway is one of these: it is
 *                  ordinary "Take Away ..." menu items on a normal order.
 *   orderType      ONLINE — open a new online order, with its own session,
 *                  order number and bill.
 *   tableSessionId an existing online order — send another round to it.
 *
 * Enforced as "exactly one" rather than a precedence order so an ambiguous
 * request is rejected outright instead of being silently resolved onto the
 * wrong session.
 */
export const createOrderSchema = z
  .object({
    tableId: z.string().uuid().optional(),
    tableSessionId: z.string().uuid().optional(),
    orderType: z.literal("ONLINE").optional(),
    /** Only meaningful with `orderType` — the details of the order being opened. */
    onlineDetails: onlineOrderDetailsSchema.optional(),
    items: z.array(orderItemInputSchema).min(1, "An order needs at least one item"),
    notes: z.string().trim().max(280).optional(),
    // Mirrors recordPaymentSchema's idempotencyKey — protects "Send Order"
    // against a double-click, a flaky-connection retry, or the client
    // replaying the same request (see orderService.createAndSendOrder).
    idempotencyKey: z.string().min(1).optional(),
  })
  .refine(
    (data) => [data.tableId, data.tableSessionId, data.orderType].filter(Boolean).length === 1,
    {
      message: "An order needs exactly one of tableId, tableSessionId or orderType",
      path: ["tableId"],
    }
  );

export type OrderItemInput = z.infer<typeof orderItemInputSchema>;
export type OnlineOrderDetailsInput = z.infer<typeof onlineOrderDetailsSchema>;
export type CreateOrderInput = z.infer<typeof createOrderSchema>;
