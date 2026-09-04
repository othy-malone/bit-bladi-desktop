import { tailwindPreset } from "@bit-bladi/config/tailwind-preset";

/** @type {import('tailwindcss').Config} */
export default {
  presets: [tailwindPreset],
  content: ["./index.html", "./src/**/*.{ts,tsx}", "../../packages/ui/src/**/*.{ts,tsx}"],
};
