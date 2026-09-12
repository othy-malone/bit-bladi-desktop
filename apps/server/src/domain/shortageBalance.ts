/**
 * The arithmetic of what is still owed on a shortage, kept here as pure
 * functions so the rules can be read and tested without a database.
 *
 * The distinction this file exists to protect:
 *
 *   CUSTOMER OUTSTANDING      what the customer still owes on their bill.
 *                             Lives on the Bill and its Payments; computed
 *                             by the existing billing code, not here.
 *
 *   ACCOUNTABILITY OUTSTANDING what is still unaccounted for on the
 *                             shortage: the loss the restaurant has not
 *                             yet got back from anyone.
 *
 * They are different amounts with different meanings and are never
 * silently converted into one another. A member of staff repaying their
 * share does not pay the customer's bill — the customer never paid, and
 * the bill's history must keep saying so. A customer settling their bill
 * does not mean any member of staff handed over money — but it does mean
 * the restaurant is no longer out of pocket, so it reduces what is left to
 * account for.
 */

/** Rounds to 2dp. Shares of an odd amount must not leave floating-point dust that blocks a final settlement. */
export const money = (n: number) => Math.round(n * 100) / 100;

export interface RecoveryLine {
  amount: number;
  source: "CUSTOMER" | "RESPONSIBLE_PERSON";
  paidByUserId: string | null;
}

export interface AssignmentLine {
  userId: string;
  amount: number;
}

export interface ShortageBalance {
  /** |difference| — the money that went missing. */
  shortage: number;
  /** Paid back by the people held responsible. Never revenue. */
  staffRecovered: number;
  /** Settled by the customer through the ordinary payment path. Revenue, on the day it arrived. */
  customerRecovered: number;
  /** Explicitly accepted as a loss by management. */
  writtenOff: number;
  /** What is still unaccounted for. Never negative. */
  outstanding: number;
}

/**
 * ORIGINAL SHORTAGE
 *   − valid customer payments
 *   − valid responsible-person recoveries
 *   − approved write-offs
 *   = REMAINING ACCOUNTABILITY BALANCE
 *
 * Floored at zero: over-recovery is refused before it is written (see
 * assertRecoveryFits), and a balance that has gone below zero through some
 * older row is reported as settled rather than as a negative debt.
 */
export function computeShortageBalance(
  shortage: number,
  recoveries: RecoveryLine[],
  writeOffs: { amount: number }[]
): ShortageBalance {
  const staffRecovered = money(
    recoveries.filter((r) => r.source === "RESPONSIBLE_PERSON").reduce((sum, r) => sum + r.amount, 0)
  );
  const customerRecovered = money(
    recoveries.filter((r) => r.source === "CUSTOMER").reduce((sum, r) => sum + r.amount, 0)
  );
  const writtenOff = money(writeOffs.reduce((sum, w) => sum + w.amount, 0));
  return {
    shortage: money(shortage),
    staffRecovered,
    customerRecovered,
    writtenOff,
    outstanding: Math.max(0, money(shortage - staffRecovered - customerRecovered - writtenOff)),
  };
}

/**
 * What one named person still owes.
 *
 * Their own payments come off their own share — Adeng paying KES 500 never
 * reduces Sarah's KES 1,000, and is never mistaken for a customer payment.
 *
 * Customer money and write-offs are different: they reduce the loss
 * overall without anybody having handed anything over, so they are spread
 * across the people responsible in proportion to their shares. A customer
 * paying the bill in full therefore clears everyone, which is the whole
 * point — nobody should still owe money for a bill that has now been paid.
 */
export function remainingForPerson(
  userId: string,
  assignments: AssignmentLine[],
  recoveries: RecoveryLine[],
  writeOffs: { amount: number }[]
): number {
  const mine = assignments.find((a) => a.userId === userId);
  if (!mine) return 0;

  const ownPayments = money(
    recoveries
      .filter((r) => r.source === "RESPONSIBLE_PERSON" && r.paidByUserId === userId)
      .reduce((sum, r) => sum + r.amount, 0)
  );

  const assignedTotal = money(assignments.reduce((sum, a) => sum + a.amount, 0));
  const shared = money(
    recoveries.filter((r) => r.source === "CUSTOMER").reduce((sum, r) => sum + r.amount, 0) +
      writeOffs.reduce((sum, w) => sum + w.amount, 0)
  );
  // Proportional, and only meaningful while somebody is assigned at all.
  const myShareOfShared = assignedTotal > 0 ? money((shared * mine.amount) / assignedTotal) : 0;

  return Math.max(0, money(mine.amount - ownPayments - myShareOfShared));
}

export interface RecoveryAttempt {
  amount: number;
  source: "CUSTOMER" | "RESPONSIBLE_PERSON";
  paidByUserId: string | null;
}

/**
 * Whether a proposed recovery fits, returning the reason it does not so the
 * caller can say something useful. Two ceilings, both of which matter:
 *
 *  - it can never exceed what is still outstanding overall, which is what
 *    stops the same loss being collected twice — once from the customer
 *    and again from the waiter;
 *  - a person's payment can never exceed what that person still owes, so
 *    one assignee cannot over-pay into somebody else's share.
 */
export function assertRecoveryFits(
  attempt: RecoveryAttempt,
  balance: ShortageBalance,
  assignments: AssignmentLine[],
  recoveries: RecoveryLine[],
  writeOffs: { amount: number }[]
): string | null {
  if (!(attempt.amount > 0)) {
    return "A recovery has to be a positive amount";
  }
  // A hundredth of a cent of tolerance so a legitimate final payment is
  // never rejected by floating-point noise.
  if (attempt.amount > balance.outstanding + 0.005) {
    return balance.outstanding <= 0
      ? "There is nothing left outstanding on this shortage — it has already been recovered or written off"
      : `Only KES ${balance.outstanding} is still outstanding on this shortage`;
  }
  if (attempt.source === "RESPONSIBLE_PERSON" && attempt.paidByUserId) {
    const owed = remainingForPerson(attempt.paidByUserId, assignments, recoveries, writeOffs);
    if (attempt.amount > owed + 0.005) {
      return owed <= 0
        ? "That person has already paid their whole share"
        : `That person only owes KES ${owed} of this shortage`;
    }
  }
  return null;
}

/**
 * Where a posted shortage stands once money has moved. Only called for a
 * shortage that has been posted; before that its stage is driven by the
 * review/assign/sign/approve path instead.
 *
 * WRITTEN_OFF wins over RECOVERED when a write-off was what closed the
 * gap, because "management accepted the loss" and "we got the money back"
 * are different outcomes and the distinction has to survive in reporting.
 */
export function stageAfterRecovery(
  balance: ShortageBalance
): "POSTED" | "PARTIALLY_RECOVERED" | "RECOVERED" | "WRITTEN_OFF" {
  const recovered = money(balance.staffRecovered + balance.customerRecovered);
  if (balance.outstanding > 0) return recovered > 0 ? "PARTIALLY_RECOVERED" : "POSTED";
  return balance.writtenOff > 0 && recovered < balance.shortage ? "WRITTEN_OFF" : "RECOVERED";
}
