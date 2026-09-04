/**
 * Shared money formatting so the server, POS, and website never round or
 * display currency differently. Prisma's `Decimal` fields serialize to
 * JSON as strings — always pass that string straight into these helpers
 * rather than coercing to `Number` yourself.
 */

export const CURRENCY = "KES";
export const LOCALE = "en-KE";

/** Display-only. Never use the returned number for financial math. */
export function moneyToDisplayNumber(value: string | number): number {
  return typeof value === "number" ? value : Number.parseFloat(value);
}

export function formatMoney(value: string | number, options?: { withSymbol?: boolean }): string {
  const amount = moneyToDisplayNumber(value);
  const withSymbol = options?.withSymbol ?? true;
  const formatted = new Intl.NumberFormat(LOCALE, {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(amount);
  return withSymbol ? `${CURRENCY} ${formatted}` : formatted;
}
