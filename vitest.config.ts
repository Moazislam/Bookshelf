import { defineConfig } from "vitest/config";
import viteConfig from "./vite.config.ts";

export default defineConfig((env) => ({
  resolve: viteConfig(env).resolve,
  test: { pool: "threads" },
}));
