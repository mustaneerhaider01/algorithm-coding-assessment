import path from "node:path";
import { loadEnv } from "vite";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  test: {
    include: ["tests/**/*.test.ts"],
    // Tests run against the DATABASE_URL in .env.local (@next/env skips .env.local when NODE_ENV=test).
    env: loadEnv("test", process.cwd(), ""),
    setupFiles: ["tests/setup.ts"],
    // DB tests share one database; run files one at a time for predictable fixtures.
    fileParallelism: false,
    testTimeout: 20_000,
  },
});
