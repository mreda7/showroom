import { fileURLToPath } from 'node:url'

import { defineConfig } from 'vitest/config'

/** Needs the local Supabase stack (`pnpm db:start`). `pnpm test` stays unit only. */
export default defineConfig({
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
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
