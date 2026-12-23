import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  expect: { timeout: 5_000 },
  fullyParallel: true,
  retries: process.env['CI'] ? 2 : 0,
  reporter: process.env['CI'] ? 'dot' : 'html',
  use: {
    baseURL: 'http://localhost:3000',
    trace: 'on-first-retry',
  },
  webServer: {
    command: 'npm run dev:client',
    url: 'http://localhost:3000',
    reuseExistingServer: !process.env['CI'],
  },
  // One project per UI variant (S3.8): the same tests must pass against every design.
  projects: (['classic', 'a', 'b', 'c'] as const).map((variant) => ({
    name: variant === 'classic' ? 'chromium' : `ui-${variant}`,
    use: {
      ...devices['Desktop Chrome'],
      storageState: {
        cookies: [],
        origins: [{ origin: 'http://localhost:3000', localStorage: [{ name: 'ui-variant', value: variant }] }],
      },
    },
  })),
});
