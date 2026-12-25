import { defineConfig } from "@playwright/test";

// e2e against the static export (the public sandbox). Real Chrome with SwiftShader so WebGL renders headless.
export default defineConfig({
  testDir: "tests/e2e",
  timeout: 120_000,
  expect: { timeout: 20_000, toHaveScreenshot: { maxDiffPixelRatio: 0.03 } },
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL: "http://127.0.0.1:8499",
    channel: "chrome",
    viewport: { width: 1400, height: 860 },
    launchOptions: { args: process.env.SWIFTSHADER || process.platform !== "darwin" ? ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] : ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] },
  },
  webServer: { command: "node scripts/serve.ts", url: "http://127.0.0.1:8499/", reuseExistingServer: true },
  snapshotPathTemplate: "tests/e2e/__screenshots__/{arg}{ext}",
});
