import { useState } from "react";

/**
 * The standard list of stock units, shared by every screen that can create
 * or edit a stock item.
 *
 * Before this existed the unit was a free-text box, and the live data drifted
 * exactly as you'd expect — "cup" alongside "cups", "piece" alongside
 * "pieces", "blow" alongside "blows". The list is deliberately singular
 * throughout so one thing has one name.
 */
export const STOCK_UNITS = [
  "plate",
  "piece",
  "cup",
  "bottle",
  "whole chicken",
  "kg",
  "litre",
  "portion",
  "pcs",
] as const;

const OTHER = "__other__";

function isPreset(unit: string) {
  return (STOCK_UNITS as readonly string[]).includes(unit);
}

/**
 * Unit dropdown with an "Other…" escape hatch for anything the list doesn't
 * cover. A value that isn't in the list — an older item saved as "cups" or
 * "blow" — opens in Other mode showing its own text, so editing an existing
 * item never silently rewrites its unit.
 */
export function UnitPicker({
  value,
  onChange,
  id,
  selectClassName,
  inputClassName,
}: {
  value: string;
  onChange: (unit: string) => void;
  id?: string;
  selectClassName?: string;
  inputClassName?: string;
}) {
  // Stays true once "Other…" is chosen, even while the box is empty —
  // otherwise the text input would vanish the moment it's cleared.
  const [otherMode, setOtherMode] = useState(value !== "" && !isPreset(value));

  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <select
        id={id}
        value={otherMode ? OTHER : value}
        onChange={(e) => {
          if (e.target.value === OTHER) {
            setOtherMode(true);
            onChange("");
          } else {
            setOtherMode(false);
            onChange(e.target.value);
          }
        }}
        className={selectClassName ?? "min-h-11 w-36 rounded-lg border border-soft-sage bg-white px-2 py-2"}
      >
        <option value="">Unit...</option>
        {STOCK_UNITS.map((u) => (
          <option key={u} value={u}>
            {u}
          </option>
        ))}
        <option value={OTHER}>Other…</option>
      </select>
      {otherMode && (
        <input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="unit"
          aria-label="Custom unit"
          autoFocus
          className={inputClassName ?? "min-h-11 w-24 rounded-lg border border-soft-sage px-2 py-2"}
        />
      )}
    </span>
  );
}
