import { fileURLToPath } from 'node:url'

import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
import { defineConfig } from 'vitest/config'

import { clientEnvCheck } from './tooling/client-env.ts'

const BACKGROUND = '#0e0f11'

export default defineConfig({
  define: {
    // Set by Vercel. The repository is public, and so is the identifier of a commit.
    __APP_RELEASE__: JSON.stringify(process.env.VERCEL_GIT_COMMIT_SHA ?? ''),
  },
  plugins: [
    react(),
    tailwindcss(),
    clientEnvCheck(),
    VitePWA({
      // A new version takes over in the background and shows on the next load: no reload under the
      // user's hands. The registration is a separate file, so that a CSP can forbid inline scripts.
      registerType: 'autoUpdate',
      injectRegister: 'script-defer',
      manifest: {
        name: 'ShowroomFlash',
        short_name: 'ShowroomFlash',
        lang: 'fr',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        theme_color: BACKGROUND,
        background_color: BACKGROUND,
        icons: [
          { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
          {
            src: '/icon-maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        skipWaiting: true,
        clientsClaim: true,
        // The shell only. There is no runtime caching: no other response is ever stored.
        globPatterns: ['**/*.{js,css,html}', 'icon.svg', 'assets/*-latin-wght-normal-*.woff2'],
      },
    }),
  ],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  test: {
    environment: 'jsdom',
    // Over the shell and the local files: no test reaches a real project.
    env: {
      VITE_SUPABASE_URL: 'https://project.example.test',
      VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test',
    },
    include: [
      'src/**/*.test.{ts,tsx}',
      'tooling/**/*.test.ts',
      'evals/**/*.test.ts',
      'tests/integration/support/**/*.test.ts',
      'supabase/functions/**/*.test.ts',
    ],
    // Otherwise a style sheet is empty, even read as text.
    css: true,
    setupFiles: ['./src/test/setup.ts'],
  },
})
