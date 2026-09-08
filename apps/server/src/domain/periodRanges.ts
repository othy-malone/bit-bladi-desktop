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

const WEEKDAY_LABELS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const MONTH_LABELS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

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
 * from — all computed in the server machine's own local time, which is
 * correct here since this is a single-restaurant, single-machine app with
 * no cross-timezone concern (§ offline desktop architecture).
 */
export function periodRangeFor(period: AnalyticsPeriod, ref: Date = new Date()): PeriodRange {
  if (period === "DAILY") {
    const start = startOfDay(ref);
    const end = addDays(start, 1);
    const buckets: PeriodBucket[] = Array.from({ length: 24 }, (_, hour) => ({
      label: `${hour.toString().padStart(2, "0")}:00`,
      start: new Date(start.getFullYear(), start.getMonth(), start.getDate(), hour),
      end: new Date(start.getFullYear(), start.getMonth(), start.getDate(), hour + 1),
    }));
    return { start, end, rangeLabel: start.toLocaleDateString("en-KE", { dateStyle: "long" }), buckets };
  }

  if (period === "WEEKLY") {
    const start = startOfWeek(ref);
    const end = addDays(start, 7);
    const buckets: PeriodBucket[] = Array.from({ length: 7 }, (_, i) => ({
      label: WEEKDAY_LABELS[i]!,
      start: addDays(start, i),
      end: addDays(start, i + 1),
    }));
    const rangeLabel = `${start.toLocaleDateString("en-KE", { month: "short", day: "numeric" })} – ${addDays(end, -1).toLocaleDateString("en-KE", { month: "short", day: "numeric", year: "numeric" })}`;
    return { start, end, rangeLabel, buckets };
  }

  if (period === "MONTHLY") {
    const start = startOfMonth(ref);
    const end = addMonths(start, 1);
    const daysInMonth = Math.round((end.getTime() - start.getTime()) / 86_400_000);
    const buckets: PeriodBucket[] = Array.from({ length: daysInMonth }, (_, i) => ({
      label: String(i + 1),
      start: addDays(start, i),
      end: addDays(start, i + 1),
    }));
    return { start, end, rangeLabel: start.toLocaleDateString("en-KE", { month: "long", year: "numeric" }), buckets };
  }

  // YEARLY
  const start = startOfYear(ref);
  const end = addYears(start, 1);
  const buckets: PeriodBucket[] = Array.from({ length: 12 }, (_, i) => ({
    label: MONTH_LABELS[i]!,
    start: addMonths(start, i),
    end: addMonths(start, i + 1),
  }));
  return { start, end, rangeLabel: String(start.getFullYear()), buckets };
}
