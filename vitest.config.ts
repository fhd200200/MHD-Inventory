import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/__tests__/**/*.test.{ts,tsx}"],
    coverage: {
      provider: "v8",
      include: ["src/server/engine/**"],
      exclude: ["**/__tests__/**"],
      thresholds: { lines: 95, branches: 90, functions: 95, statements: 95 },
    },
  },
});
