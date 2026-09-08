import { baseConfig } from "@bit-bladi/config/eslint-base";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";

export default [
  // src-tauri/resources is a generated build artifact (scripts/build-desktop.mjs
  // copies the compiled server there wholesale) — it's plain Node output, not
  // source, and isn't meant to pass this app's browser/React lint rules.
  { ignores: ["src-tauri/**"] },
  ...baseConfig,
  {
    plugins: { "react-hooks": reactHooks, "react-refresh": reactRefresh },
    rules: {
      ...reactHooks.configs.recommended.rules,
      "react-refresh/only-export-components": "warn",
    },
  },
];
