/**
 * Bit Bladi brand palette (docs/ARCHITECTURE.md, master brief §3).
 * Used only for values shared by both apps/pos and apps/web — each app
 * still owns its own tailwind.config with this spread in, not a shared
 * layout or component library beyond packages/ui's primitives.
 *
 * 2026-09-08 restyle: retinted to the new brand reference. `muted-gold` is
 * retired (no equivalent in the new palette) — every former muted-gold
 * usage was individually replaced with `burgundy` or `blush` at its call
 * site based on what it actually was (a total/key-number vs. a soft tinted
 * background), not a blind rename. `burgundy` is deliberately reserved for
 * text/emphasis (totals, key numbers, a selected highlight) — never a
 * button or card fill — per the brand brief.
 */
export const brandColors = {
  "sage-green": "#5B786D", // primary buttons, active/selected states, key icons
  "soft-sage": "#829F8B", // secondary accents, hover states (was a paler green — now the brief's Muted Eucalyptus Green, applied as-is)
  "warm-white": "#F5F3ED", // main app/page background
  burgundy: "#5E1724", // sparing emphasis only — totals, key numbers, a selected highlight; never a large background area
  blush: "#E3C2BF", // soft tinted backgrounds behind badges/highlights
};

/** @type {import('tailwindcss').Config} */
export const tailwindPreset = {
  theme: {
    extend: {
      colors: brandColors,
      borderRadius: {
        lg: "0.875rem", // was Tailwind's default 0.5rem — rounder cards/panels to match the design reference
        xl: "1.25rem",
      },
    },
  },
};
