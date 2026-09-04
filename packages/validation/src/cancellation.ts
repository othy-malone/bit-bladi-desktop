import { z } from "zod";

export const requestCancellationSchema = z.object({
  reason: z.string().trim().min(1, "A reason is required").max(280),
});

export type RequestCancellationInput = z.infer<typeof requestCancellationSchema>;
