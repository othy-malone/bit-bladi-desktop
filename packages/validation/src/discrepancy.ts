import { z } from "zod";
import {
  DISCREPANCY_ACCOUNTABILITY,
  DRAWER_PAYMENT_METHOD_CODES,
  SHORTAGE_RECOVERY_SOURCES,
} from "@bit-bladi/types";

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
 * Naming who carries a shortage, as people and amounts rather than a role
 * bucket. Sent as the whole set, replacing whatever was there before —
 * same reasoning as the menu recipe editor: the manager's screen is always
 * the truth and there is no partial-update state to reconcile.
 *
 * An empty list is allowed and means "nobody is named any more", which is
 * how a manager undoes a wrong assignment. The service refuses a total
 * above the shortage; a total *below* it is deliberately allowed, leaving
 * the remainder visibly outstanding rather than silently absorbed.
 */
export const assignResponsibilitySchema = z.object({
  assignments: z
    .array(
      z.object({
        userId: z.string().uuid(),
        amount: z.number().positive(),
      })
    )
    .max(10)
    .refine((rows) => new Set(rows.map((r) => r.userId)).size === rows.length, {
      message: "The same person is listed twice — combine their shares into one amount",
    }),
  reason: z.string().trim().min(3).max(500),
});

/**
 * Recording the signature on the printed accountability form. `userId` is
 * whose share is being signed for: omitted means "my own". A manager may
 * pass someone else's id to record that their signed paper form came back;
 * anyone else passing another person's id is refused by the service.
 */
export const acknowledgeShortageSchema = z.object({
  userId: z.string().uuid().optional(),
});

/**
 * Money coming back against a posted shortage.
 *
 * CUSTOMER goes through the ordinary payment path and becomes a real
 * Payment on the bill — so it needs the same fields any payment needs, and
 * `paidByUserId` is meaningless for it. RESPONSIBLE_PERSON is a named
 * person paying down their own share and must say who; it creates no
 * Payment and never touches revenue.
 */
export const recordRecoverySchema = z
  .object({
    source: z.enum(SHORTAGE_RECOVERY_SOURCES),
    amount: z.number().positive(),
    // Money physically coming back in, so it is always on a drawer rail —
    // never ONLINE, which nobody can hand over at the counter.
    methodCode: z.enum(DRAWER_PAYMENT_METHOD_CODES),
    /** Required for RESPONSIBLE_PERSON, refused for CUSTOMER — see the refine below. */
    paidByUserId: z.string().uuid().optional(),
    channel: z.string().trim().max(60).optional(),
    reference: z.string().trim().max(120).optional(),
    note: z.string().trim().max(300).optional(),
    /** Protects a double-tapped "Record recovery" exactly as payments are protected. */
    idempotencyKey: z.string().trim().min(8).max(120).optional(),
  })
  .refine((v) => v.source !== "RESPONSIBLE_PERSON" || !!v.paidByUserId, {
    message: "Say which responsible person is paying",
    path: ["paidByUserId"],
  })
  .refine((v) => v.source !== "CUSTOMER" || !v.paidByUserId, {
    message: "A customer payment is not paid by a member of staff",
    path: ["paidByUserId"],
  });

/**
 * Management accepting part or all of a shortage as a loss. Never
 * automatic: the amount and the reason are both mandatory, and an
 * unassigned or simply uncollected balance is never written off on its
 * own.
 */
export const writeOffShortageSchema = z.object({
  amount: z.number().positive(),
  reason: z.string().trim().min(3).max(500),
});

/** Manager approval of the assignment set — the step that posts it. */
export const approveShortageSchema = z.object({
  reason: z.string().trim().min(3).max(500).optional(),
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
  mpesaOnlineCounted: z.number().nonnegative().optional(),
  cardCounted: z.number().nonnegative().optional(),
});

export type CreateDiscrepancyInput = z.infer<typeof createDiscrepancySchema>;
export type ResolveDiscrepancyInput = z.infer<typeof resolveDiscrepancySchema>;
export type AssignDiscrepancyInput = z.infer<typeof assignDiscrepancySchema>;
export type AssignResponsibilityInput = z.infer<typeof assignResponsibilitySchema>;
export type AcknowledgeShortageInput = z.infer<typeof acknowledgeShortageSchema>;
export type ApproveShortageInput = z.infer<typeof approveShortageSchema>;
export type RecordRecoveryInput = z.infer<typeof recordRecoverySchema>;
export type WriteOffShortageInput = z.infer<typeof writeOffShortageSchema>;
export type ShiftActualsInput = z.infer<typeof shiftActualsSchema>;
