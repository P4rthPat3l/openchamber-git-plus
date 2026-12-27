import { defineConfig, devices } from '@playwright/test';

const port = 4179;

export default defineConfig({
  testDir: 'tests/ui',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  use: { baseURL: `http://127.0.0.1:${port}`, trace: 'retain-on-failure' },
  projects: [
    { name: 'wide', testIgnore: /phone\.spec\.ts$/, use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } } },
    { name: 'narrow', testIgnore: /phone\.spec\.ts$/, use: { ...devices['Desktop Chrome'], viewport: { width: 392, height: 800 } } },
    // A small touch phone, in Chromium: coarse pointer, no hover, 16 px input text and the real viewport meta.
    { name: 'phone', testMatch: /phone\.spec\.ts$/, use: { ...devices['Pixel 7'], viewport: { width: 360, height: 740 } } },
  ],
  webServer: {
    command: 'bun tests/harness/server.ts',
    url: `http://127.0.0.1:${port}/`,
    reuseExistingServer: false,
    // Killed outright, the server could not stop the service or remove its data folder.
    gracefulShutdown: { signal: 'SIGTERM', timeout: 2_000 },
  },
});
