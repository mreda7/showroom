import { defineConfig } from 'vitest/config'

/** Needs the local Supabase stack (`pnpm db:start`). `pnpm test` stays unit only. */
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/integration/*.test.ts'],
    globalSetup: ['./tests/integration/support/global-setup.ts'],
    // The files share one database.
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 60_000,
  },
})
