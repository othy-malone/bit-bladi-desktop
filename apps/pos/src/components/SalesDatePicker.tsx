/**
 * The "Sales date" calendar shared by the Dashboard and Reports. `value` is
 * the date shown (YYYY-MM-DD, restaurant-local); `today` comes from the
 * server so the browser's own clock/time zone never decides what "today" is.
 */
export function SalesDatePicker({
  value,
  today,
  active,
  onChange,
}: {
  value: string;
  today: string | undefined;
  /** Highlighted when a specific past date (not the live view) is selected. */
  active: boolean;
  onChange: (date: string) => void;
}) {
  return (
    <label
      className={`flex items-center gap-2 rounded-lg border bg-white shadow-sm px-3 py-1 ${
        active ? "border-sage-green ring-1 ring-sage-green" : "border-soft-sage"
      }`}
    >
      <span className="text-xs font-medium uppercase tracking-wide text-neutral-500">Sales date</span>
      <input
        type="date"
        value={value}
        max={today}
        onChange={(e) => e.target.value && onChange(e.target.value)}
        className="min-h-9 rounded-md px-1 text-sm text-neutral-800 focus:outline-none focus:ring-2 focus:ring-sage-green"
        aria-label="Sales date"
      />
    </label>
  );
}
