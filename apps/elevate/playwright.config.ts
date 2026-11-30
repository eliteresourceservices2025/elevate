import { defineConfig, devices } from "@playwright/test";

// Local run: `supabase start`, `pnpm db:migrate`, then `pnpm test:e2e`.
// If your own dev server is already running, point at it: E2E_BASE_URL=http://localhost:3000 pnpm test:e2e
const externalUrl = process.env.E2E_BASE_URL;
const port = 3100;
const baseURL = externalUrl ?? `http://localhost:${port}`;

// Calls run on the fake media layer, so no Cloudflare account is touched. CALLS_REAL=1 switches to the real service and runs
// calls-real.spec.ts instead of calls.spec.ts.
const realCalls = process.env.CALLS_REAL === "1";
// The strict-clock test calls the host's backstop route. This value only reaches the local test server and the tests.
process.env.CRON_SECRET ??= "e2e-local-cron-secret";

export default defineConfig({
  testDir: "./tests/e2e",
  // The tests share one development server that compiles pages on demand, so allow for slow moments.
  timeout: 180_000,
  expect: { timeout: 20_000 },
  // One at a time by default: the tests share that server and one database (payroll periods and pay settings are global), and
  // with several workers a laptop spends longer compiling than the tests allow. E2E_WORKERS raises it on a bigger machine.
  workers: Number(process.env.E2E_WORKERS ?? 1),
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: { baseURL, trace: "on-first-retry" },
  projects: [
    // A fake microphone so the voice-note test can record without a real device or a permission prompt.
    { name: "chromium", use: { ...devices["Desktop Chrome"], permissions: ["microphone"], launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] } }, testIgnore: /privacy-gate/ },
    // Publishing a privacy notice stops every signed-in person at the acceptance screen, so this runs alone, last.
    { name: "privacy-gate", use: { ...devices["Desktop Chrome"] }, testMatch: /privacy-gate/, dependencies: ["chromium"] },
  ],
  webServer: externalUrl
    ? undefined
    : {
        command: `pnpm exec next dev --port ${port}`,
        url: `${baseURL}/login`,
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
        env: {
          CRON_SECRET: process.env.CRON_SECRET,
          CALLS_FAKE: realCalls ? "0" : "1",
          NEXT_PUBLIC_CALLS_FAKE: realCalls ? "0" : "1",
        },
      },
});
