import {
  browserTracingCoreIntegration,
  captureException,
  dedupeIntegration,
  eventFiltersIntegration,
  fetchTracingIntegration,
  getClient,
  globalHandlersIntegration,
  httpContextIntegration,
  init,
  linkedErrorsIntegration,
  makeFetchTransport,
  startBrowserTracingNavigationSpan,
  startBrowserTracingPageLoadSpan,
  updateSpanName,
  xhrTracingIntegration,
  type BrowserOptions,
} from '@sentry/react'
import type { createBrowserRouter } from 'react-router'

import { filteredTransport } from '@/lib/monitoring/envelope'

/** Share of the page loads and route changes that are traced, from 0 to 1. */
const TRACES_SAMPLE_RATE = 1

interface MonitoringOptions {
  /** Address that receives the reports. Without it, nothing is ever sent. */
  dsn: string | undefined
  environment: string
  release?: string
  /** Replaced by tests. */
  transport?: BrowserOptions['transport']
}

/** Reports errors and traces, without personal data: `envelope.ts` decides what is sent. */
export function startMonitoring({
  dsn,
  environment,
  release,
  transport = makeFetchTransport,
}: MonitoringOptions): void {
  if (!dsn) return
  try {
    init({
      dsn,
      environment,
      release,
      transport: filteredTransport(transport),
      // An explicit list: no breadcrumb, session, replay, profile or log.
      defaultIntegrations: false,
      integrations: [
        eventFiltersIntegration(),
        globalHandlersIntegration(),
        linkedErrorsIntegration(),
        dedupeIntegration(),
        httpContextIntegration(),
        browserTracingCoreIntegration({
          // `traceRoutes` starts the traces, with the pattern of the route as their name.
          instrumentPageLoad: false,
          instrumentNavigation: false,
          instrumentBfcacheRestore: false,
        }),
        fetchTracingIntegration(),
        xhrTracingIntegration(),
      ],
      maxBreadcrumbs: 0,
      sendClientReports: false,
      dataCollection: {
        userInfo: false,
        cookies: false,
        httpHeaders: false,
        httpBodies: [],
        urlQueryParams: false,
      },
      enhanceFetchErrorMessages: false,
      tracesSampleRate: TRACES_SAMPLE_RATE,
      // One event per trace, sent when it ends.
      traceLifecycle: 'static',
      // No tracing header on any request, Supabase included.
      tracePropagationTargets: [],
    })
  } catch {
    // The application works without monitoring.
  }
}

/** Reports an error that React or the router caught. Does nothing when monitoring is off. */
export function reportError(error: unknown): void {
  captureException(error)
}

type Router = ReturnType<typeof createBrowserRouter>

/** `/garages/:id` for `/garages/42`. A path that starts with `/` already holds its parents. */
function routePattern({ matches }: Router['state']): string {
  return matches.reduce((pattern, { route: { path } }) => {
    if (!path) return pattern
    return path.startsWith('/') ? path : `${pattern.replace(/\/$/, '')}/${path}`.replace('/*', '*')
  }, '')
}

/** Sends one trace for the page load, then one for each change of page. */
export function traceRoutes(router: Router): void {
  const client = getClient()
  if (!client) return

  const spanOptions = (op: string) => ({
    name: routePattern(router.state),
    op,
    attributes: { 'sentry.segment.name.source': 'route' as const },
  })
  let { pathname } = router.state.location
  let span = startBrowserTracingPageLoadSpan(client, spanOptions('pageload'))

  router.subscribe((state) => {
    if (state.location.pathname === pathname) return
    pathname = state.location.pathname
    // A redirect belongs to the page that led to it.
    if (state.historyAction === 'REPLACE' && span?.isRecording()) {
      updateSpanName(span, routePattern(state))
      span.setAttribute('sentry.segment.name.source', 'route')
      return
    }
    span = startBrowserTracingNavigationSpan(client, spanOptions('navigation'))
  })
}
