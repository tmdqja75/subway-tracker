import { defineConfig, devices } from "@playwright/test";

// Headless browsers have no graphics card; this draws the 3D map in software.
const launchOptions = { args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] };

export default defineConfig({
  testDir: ".",
  testMatch: ["e2e/**/*.spec.ts", "test/e2e/**/*.spec.ts"],
  use: {
    baseURL: "http://127.0.0.1:4173",
    trace: "on-first-retry",
    launchOptions,
  },
  // The same static files the server hosts, not the dev server.
  webServer: {
    command: "npm run build && npx serve out -l tcp://127.0.0.1:4173",
    url: "http://127.0.0.1:4173",
    reuseExistingServer: false,
    timeout: 120_000,
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "mobile-chrome", use: { ...devices["Pixel 5"] } },
  ],
});
