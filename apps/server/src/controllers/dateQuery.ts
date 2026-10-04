import { AppError } from "../lib/AppError.js";
import { parseDateKey } from "../domain/periodRanges.js";

/**
 * Optional `date=YYYY-MM-DD` (a restaurant-local calendar date) on a report
 * or analytics request. Omitted = now, i.e. the live current day/period.
 */
export function parseDateQuery(value: unknown): Date | undefined {
  if (value === undefined || value === "") return undefined;
  const date = typeof value === "string" ? parseDateKey(value) : null;
  if (!date) throw AppError.badRequest("date must be a calendar date written YYYY-MM-DD");
  return date;
}
