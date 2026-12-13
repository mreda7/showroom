import { defineConfig, devices } from '@playwright/test'

const URL = 'http://127.0.0.1:4173'

/** Runs on the production build: the service worker does not exist in development. */
export default defineConfig({
  testDir: './e2e',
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
  },
  webServer: {
    command: 'pnpm build && pnpm exec vite preview --host 127.0.0.1 --port 4173 --strictPort',
    // A real address in the shell or in a local file must not receive reports from the tests.
    env: { VITE_SENTRY_DSN: '' },
    url: URL,
  },
})
