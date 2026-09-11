import { z } from "zod";

/** A cashier asking for a refund on one payment of a PAID bill. The reason is mandatory. */
export const requestRefundSchema = z.object({
  paymentId: z.string().uuid(),
  amount: z.number().positive(),
  reason: z.string().trim().min(3).max(500),
});

/** A manager's APPROVE or REJECT — the decision reason is mandatory either way. */
export const decideRefundSchema = z.object({
  decisionReason: z.string().trim().min(3).max(500),
});

export type RequestRefundInput = z.infer<typeof requestRefundSchema>;
export type DecideRefundInput = z.infer<typeof decideRefundSchema>;
