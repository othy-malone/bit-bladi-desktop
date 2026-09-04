import { baseConfig } from "@bit-bladi/config/eslint-base";

export default [
  ...baseConfig,
  {
    files: ["scripts/**/*.mjs"],
    languageOptions: {
      globals: { console: "readonly", process: "readonly" },
    },
  },
];
