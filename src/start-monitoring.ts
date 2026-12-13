/** Imported first by `main.tsx`, so that an error in any other module is reported too. */
import { startMonitoring } from '@/lib/monitoring'

startMonitoring({
  dsn: import.meta.env.VITE_SENTRY_DSN,
  environment: import.meta.env.VITE_APP_ENV || 'local',
  release: __APP_RELEASE__ || undefined,
})
