import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { defineConfig } from "vitest/config";

const require = createRequire(import.meta.url);

// Database settings: real environment variables win, then .env.test, then the example file.
process.loadEnvFile(existsSync(".env.test") ? ".env.test" : ".env.test.example");
process.env.NODE_MODULES_PATH ??= resolve("node_modules");

export default defineConfig({
  resolve: {
    // @nocobase/test ships no ESM server build; use its CommonJS server entry.
    alias: {
      "@nocobase/test": join(dirname(require.resolve("@nocobase/test")), "server/index.js"),
    },
  },
  test: {
    include: ["src/**/__integration__/**/*.test.ts"],
    testTimeout: 120_000,
    hookTimeout: 180_000,
    fileParallelism: false,
    pool: "forks",
    server: { deps: { external: [/@nocobase\//, /node_modules/] } },
  },
});
