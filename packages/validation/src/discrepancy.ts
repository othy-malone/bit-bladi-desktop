import { z } from "zod";
import { DISCREPANCY_ACCOUNTABILITY } from "@bit-bladi/types";

/**
 * A manager raising a discrepancy against a specific bill — money that was
 * owed and never reached the till. The reason is mandatory everywhere in
 * this workflow: a shortage with no explanation is exactly the thing this
 * feature exists to prevent.
 *
 * expected/actual are optional: when omitted they come straight from the
 * bill's own records (its total, and what was actually recorded against
 * it), so the default is never a typed-in figure. A manager supplies them
 * only when the real-world amounts differ from what the POS holds — e.g.
 * the customer paid the waiter in full but less reached the till.
 */
export const createDiscrepancySchema = z.object({
  billId: z.string().uuid(),
  expectedAmount: z.number().nonnegative().optional(),
  actualAmount: z.number().nonnegative().optional(),
  accountability: z.enum(DISCREPANCY_ACCOUNTABILITY),
  reason: z.string().trim().min(3).max(500),
});

/**
 * Resolving one. The manager may reassign accountability at the same time
 * (a shortage first logged as UNASSIGNED usually gets a real owner once
 * they've asked the people involved), and must say why either way.
 */
export const resolveDiscrepancySchema = z.object({
  resolutionReason: z.string().trim().min(3).max(500),
  accountability: z.enum(DISCREPANCY_ACCOUNTABILITY).optional(),
});

/** Assigning (or reassigning) who carries an open discrepancy, without resolving it. */
export const assignDiscrepancySchema = z.object({
  accountability: z.enum(DISCREPANCY_ACCOUNTABILITY),
  reason: z.string().trim().min(3).max(500),
});

/**
 * What actually arrived on each rail, entered at shift close. Cash keeps
 * its existing dedicated field; these are the non-cash counterparts, all
 * optional so a shift with nothing on a rail doesn't have to type a zero.
 */
export const shiftActualsSchema = z.object({
  mpesaPaybillCounted: z.number().nonnegative().optional(),
  mpesaSendMoneyCounted: z.number().nonnegative().optional(),
  mpesaPochiCounted: z.number().nonnegative().optional(),
  cardCounted: z.number().nonnegative().optional(),
});

export type CreateDiscrepancyInput = z.infer<typeof createDiscrepancySchema>;
export type ResolveDiscrepancyInput = z.infer<typeof resolveDiscrepancySchema>;
export type AssignDiscrepancyInput = z.infer<typeof assignDiscrepancySchema>;
export type ShiftActualsInput = z.infer<typeof shiftActualsSchema>;
