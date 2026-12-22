import { defineConfig } from '@playwright/test';

const PANEL_URL = 'http://127.0.0.1:3107';
const FAKE_URL = 'http://127.0.0.1:4017';

export default defineConfig({
  testDir: './e2e',
  testMatch: '*.spec.ts',
  // The tests share one fake Supabase Auth and core and change its behavior, so they run one at a time.
  workers: 1,
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: { baseURL: PANEL_URL, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
  webServer: [
    {
      command: 'node e2e/fake-services.ts',
      url: `${FAKE_URL}/__stats`,
      reuseExistingServer: false,
    },
    {
      command: 'next build && next start --hostname 127.0.0.1 --port 3107',
      url: PANEL_URL,
      reuseExistingServer: false,
      timeout: 240_000,
      env: {
        PANEL_SUPABASE_URL: FAKE_URL,
        // Throwaway values for tests only, shaped like the real keys.
        PANEL_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_e2e',
        PANEL_SUPABASE_SECRET_KEY: 'sb_secret_e2e',
        PANEL_TRUSTED_PROXY_HOPS: '1',
        PANEL_PWNED_PASSWORDS_URL: FAKE_URL,
        PANEL_BASE_URL: PANEL_URL,
        PANEL_CORE_API_URL: FAKE_URL,
        PANEL_ANALYTICS_API_URL: FAKE_URL,
        PANEL_SESSION_SECRET: 'e2e-only-session-secret-not-used-anywhere-else',
      },
    },
  ],
});
