import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "dist/**",
      "coverage/**",
      "node_modules/**",
      "docs/.vitepress/cache/**",
      "storage/**",
      // Package entry files: one CommonJS line each, required by NocoBase.
      "client.js",
      "client-v2.js",
      "server.js",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/consistent-type-imports": "error",
      eqeqeq: ["error", "always"],
      "no-console": ["error", { allow: ["warn", "error"] }],
    },
  },
  {
    files: ["scripts/**/*.mjs"],
    languageOptions: {
      globals: {
        process: "readonly",
        console: "readonly",
        fetch: "readonly",
        performance: "readonly",
      },
    },
    rules: { "no-console": "off" },
  },
  {
    files: ["**/__tests__/**", "**/__integration__/**"],
    rules: { "@typescript-eslint/no-non-null-assertion": "off" },
  },
);
