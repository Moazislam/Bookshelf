import { defineConfig } from "vitest/config";
import viteConfig from "./vite.config.ts";

export default defineConfig((env) => ({
  resolve: viteConfig(env).resolve,
  test: {
    pool: "threads",
    include: ["src/**/*.test.{ts,tsx}"],
    coverage: {
      provider: "v8",
      thresholds: { statements: 28.04, branches: 22.44, functions: 21.39, lines: 29.99 },
      include: ["src/**/*.{ts,tsx}"],
      exclude: ["src/**/*.test.*", "src/**/*.d.ts", "src/**/vendor/**"],
      reporter: ["text-summary", "json-summary", "html"],
    },
  },
}));
