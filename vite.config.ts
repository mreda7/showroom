import { fileURLToPath } from 'node:url'

import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

import { clientEnvCheck } from './tooling/client-env.ts'

export default defineConfig({
  plugins: [react(), tailwindcss(), clientEnvCheck()],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  test: {
    environment: 'jsdom',
    include: [
      'src/**/*.test.{ts,tsx}',
      'tooling/**/*.test.ts',
      'tests/integration/support/**/*.test.ts',
    ],
    setupFiles: ['./src/test/setup.ts'],
  },
})
