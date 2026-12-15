import { defineConfig, devices } from '@playwright/test'

// Stops the run when the local Supabase stack is missing, or when an address is not local.
import { stack } from './e2e/acceptance/support/stack.ts'

const URL = 'http://127.0.0.1:4173'

/** Runs on the production build: the service worker does not exist in development. */
export default defineConfig({
  testDir: './e2e',
  globalSetup: './e2e/support/global-setup.ts',
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  // The report is public: without this, it holds the name and the email of the commit author.
  captureGitInfo: { commit: false, diff: false },
  use: {
    ...devices['Desktop Chrome'],
    baseURL: URL,
    viewport: { width: 375, height: 667 },
    locale: 'fr-FR',
    // Uploaded by CI and public: tests only use fictitious data.
    trace: 'retain-on-failure',
    // The last screen of each test.
    screenshot: { mode: 'on', fullPage: true },
  },
  webServer: {
    command: 'pnpm build && pnpm exec vite preview --host 127.0.0.1 --port 4173 --strictPort',
    // Over the shell and the local files: a hosted project must not receive anything from the tests.
    env: {
      VITE_SUPABASE_URL: stack.apiUrl,
      VITE_SUPABASE_PUBLISHABLE_KEY: stack.publishableKey,
      VITE_SENTRY_DSN: '',
      VITE_APP_ENV: 'local',
    },
    url: URL,
  },
})
