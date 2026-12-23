import { defineConfig, devices } from '@playwright/test';
import path from 'node:path';

// S3.6: a fake microphone that plays a synthetic clip (e2e/fixtures/make-order-clip.mjs).
// Playwright loads this config as CommonJS, so __dirname is this file's folder.
const FAKE_MIC_CLIP = path.join(__dirname, 'e2e', 'fixtures', 'order-clip.wav');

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
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        permissions: ['microphone'],
        launchOptions: {
          args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${FAKE_MIC_CLIP}`],
        },
      },
    },
  ],
});
