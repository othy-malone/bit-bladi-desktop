import js from "@eslint/js";
import tseslint from "typescript-eslint";

/**
 * Shared base ESLint flat config. Each app/package spreads this and adds
 * its own environment-specific plugins (e.g. React hooks rules).
 */
export const baseConfig = tseslint.config(
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    ignores: ["dist/**", "node_modules/**", "build/**", "generated/**"],
  },
  {
    rules: {
      "@typescript-eslint/no-unused-vars": ["warn", { argsIgnorePattern: "^_" }],
    },
  }
);
