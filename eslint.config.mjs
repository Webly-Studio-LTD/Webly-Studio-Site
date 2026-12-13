// ESLint's recommended rules for the site's JavaScript. Unused variables are
// warnings, not errors, so the existing code passes while still being flagged.
import js from "@eslint/js";
import globals from "globals";

export default [
  { ignores: ["node_modules/", "style.css"] },
  js.configs.recommended,
  {
    files: ["api/**/*.js", "test/**/*.js", "tailwind.config.js"],
    languageOptions: { sourceType: "commonjs", globals: { ...globals.node } },
  },
  {
    files: ["scripts/**/*.mjs", "eslint.config.mjs"],
    languageOptions: { sourceType: "module", globals: { ...globals.node } },
  },
  {
    files: ["js/**/*.js", "sw.js"],
    languageOptions: {
      sourceType: "script",
      globals: { ...globals.browser, ...globals.serviceworker, module: "writable" },
    },
  },
  { rules: { "no-unused-vars": "warn" } },
];
