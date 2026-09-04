/**
 * Bit Bladi brand palette (docs/ARCHITECTURE.md, master brief §3).
 * Used only for values shared by both apps/pos and apps/web — each app
 * still owns its own tailwind.config with this spread in, not a shared
 * layout or component library beyond packages/ui's primitives.
 */
export const brandColors = {
  "sage-green": "#8FA28A",
  "soft-sage": "#C7D3C0",
  "warm-white": "#F7F4ED",
  "muted-gold": "#C8A96B",
};

/** @type {import('tailwindcss').Config} */
export const tailwindPreset = {
  theme: {
    extend: {
      colors: brandColors,
    },
  },
};
