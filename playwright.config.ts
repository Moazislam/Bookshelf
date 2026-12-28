import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  workers: 1,
  timeout: 30000,
  expect: { timeout: 10000 },
  use: {
    actionTimeout: 10000,
    baseURL: "http://127.0.0.1:1421",
    channel: process.env.PLAYWRIGHT_CHANNEL,
    viewport: { width: 1440, height: 960 },
    reducedMotion: "reduce",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: "pnpm exec vite --host 127.0.0.1 --port 1421",
    url: "http://127.0.0.1:1421",
    timeout: 90000,
  },
});
