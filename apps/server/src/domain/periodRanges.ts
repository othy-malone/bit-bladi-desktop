import type { AnalyticsPeriod } from "@bit-bladi/types";

export interface PeriodBucket {
  label: string;
  start: Date;
  end: Date;
}

export interface PeriodRange {
  start: Date;
  end: Date;
  rangeLabel: string;
  buckets: PeriodBucket[];
}

const WEEKDAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH_LABELS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const pad2 = (n: number) => n.toString().padStart(2, "0");

/** "03 October 2026" — an exact date, never a vague label. */
export function formatLongDate(d: Date): string {
  return `${pad2(d.getDate())} ${MONTH_NAMES[d.getMonth()]} ${d.getFullYear()}`;
}

/** "03 Oct 2026". */
function formatShortDate(d: Date): string {
  return `${pad2(d.getDate())} ${MONTH_LABELS[d.getMonth()]} ${d.getFullYear()}`;
}

/** "2026-10-03": the restaurant-local calendar date of `d`. */
export function toDateKey(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/**
 * A "YYYY-MM-DD" sales date (the Dashboard's date picker) as a moment inside
 * that restaurant-local calendar day — noon, well clear of either midnight —
 * or null if it isn't a real date ("2026-02-30", junk).
 */
export function parseDateKey(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(year, month - 1, day, 12);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
  return date;
}

function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function addDays(d: Date, n: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
}

/** Monday-start week, matching the restaurant's own Mon–Sun opening-hours convention (see RestaurantSettings.hours). */
function startOfWeek(d: Date): Date {
  const day = startOfDay(d);
  const offsetFromMonday = (day.getDay() + 6) % 7;
  return addDays(day, -offsetFromMonday);
}

function startOfMonth(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), 1);
}

function addMonths(d: Date, n: number): Date {
  return new Date(d.getFullYear(), d.getMonth() + n, 1);
}

function startOfYear(d: Date): Date {
  return new Date(d.getFullYear(), 0, 1);
}

function addYears(d: Date, n: number): Date {
  return new Date(d.getFullYear() + n, 0, 1);
}

/**
 * Every period's [start, end) window and the buckets its chart is drawn
 * from — all computed in the server's local time, which lib/env.ts pins to
 * the restaurant's APP_TIMEZONE (Africa/Nairobi) even on a UTC cloud host,
 * so a 23:30 Nairobi sale is never filed under the next UTC date. Bucket
 * labels are exact dates ("Mon 29 Sep 2026", "03 Oct 2026", "Jan 2026").
 */
export function periodRangeFor(period: AnalyticsPeriod, ref: Date = new Date()): PeriodRange {
  if (period === "DAILY") {
    const start = startOfDay(ref);
    const end = addDays(start, 1);
    const buckets: PeriodBucket[] = Array.from({ length: 24 }, (_, hour) => ({
      label: `${pad2(hour)}:00`,
      start: new Date(start.getFullYear(), start.getMonth(), start.getDate(), hour),
      end: new Date(start.getFullYear(), start.getMonth(), start.getDate(), hour + 1),
    }));
    return { start, end, rangeLabel: formatLongDate(start), buckets };
  }

  if (period === "WEEKLY") {
    const start = startOfWeek(ref);
    const end = addDays(start, 7);
    const buckets: PeriodBucket[] = Array.from({ length: 7 }, (_, i) => {
      const day = addDays(start, i);
      return { label: `${WEEKDAY_LABELS[day.getDay()]} ${formatShortDate(day)}`, start: day, end: addDays(start, i + 1) };
    });
    const rangeLabel = `${formatShortDate(start)} – ${formatShortDate(addDays(end, -1))}`;
    return { start, end, rangeLabel, buckets };
  }

  if (period === "MONTHLY") {
    const start = startOfMonth(ref);
    const end = addMonths(start, 1);
    const daysInMonth = Math.round((end.getTime() - start.getTime()) / 86_400_000);
    const buckets: PeriodBucket[] = Array.from({ length: daysInMonth }, (_, i) => ({
      label: formatShortDate(addDays(start, i)),
      start: addDays(start, i),
      end: addDays(start, i + 1),
    }));
    return { start, end, rangeLabel: `${MONTH_NAMES[start.getMonth()]} ${start.getFullYear()}`, buckets };
  }

  // YEARLY
  const start = startOfYear(ref);
  const end = addYears(start, 1);
  const buckets: PeriodBucket[] = Array.from({ length: 12 }, (_, i) => ({
    label: `${MONTH_LABELS[i]!} ${start.getFullYear()}`,
    start: addMonths(start, i),
    end: addMonths(start, i + 1),
  }));
  return { start, end, rangeLabel: String(start.getFullYear()), buckets };
}
