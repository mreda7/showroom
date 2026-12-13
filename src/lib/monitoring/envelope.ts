import type { BrowserOptions, Event, Exception, StackFrame } from '@sentry/react'

import { parseUrl, redactPath, redactScriptUrl, redactText } from '@/lib/monitoring/redact'

type SpanJSON = NonNullable<Event['spans']>[number]
type MakeTransport = NonNullable<BrowserOptions['transport']>
type Envelope = Parameters<ReturnType<MakeTransport>['send']>[0]

const MAX_TEXT = 1000

const text = (value: string | undefined) =>
  value === undefined ? undefined : redactText(value).slice(0, MAX_TEXT)

/** Operations are names of the SDK, such as `http.client`. */
const operation = (value: unknown) =>
  typeof value === 'string' && /^[a-z][a-z._-]{0,39}$/i.test(value) ? value : undefined

const HTTP_METHOD = /^(?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/

/** Fields of every payload. `infer_ip` asks the server not to store the address of the sender. */
function commonFields({ event_id, timestamp, platform, environment, release }: Event) {
  return {
    event_id,
    timestamp,
    platform: platform ?? 'javascript',
    environment,
    release,
    sdk: { settings: { infer_ip: 'never' as const } },
  }
}

function filterFrame({ filename, function: name, lineno, colno }: StackFrame): StackFrame {
  return {
    filename: filename && (/^[\w-]+:/.test(filename) ? redactScriptUrl(filename) : text(filename)),
    function: text(name),
    lineno,
    colno,
  }
}

function filterException({ type, value, stacktrace }: Exception): Exception {
  return {
    type: text(type),
    value: text(value),
    stacktrace: stacktrace && { frames: stacktrace.frames?.map(filterFrame) },
  }
}

function filterError(event: Event): Event {
  const url = event.request?.url
  return {
    ...commonFields(event),
    level: event.level,
    message: text(event.message),
    exception: event.exception && { values: event.exception.values?.map(filterException) },
    request: url === undefined ? undefined : { url: redactPath(new URL(url).pathname) },
  }
}

function filterRequest(data: SpanJSON['data']): SpanJSON['data'] {
  const method = data['http.request.method']
  const address = data['url.full']
  const url = typeof address === 'string' ? parseUrl(address, window.location.origin) : undefined
  return {
    'http.request.method':
      typeof method === 'string' && HTTP_METHOD.test(method) ? method : undefined,
    'server.address': url?.host,
    'url.path': url ? redactPath(url.pathname) : undefined,
  }
}

function filterSpan(span: SpanJSON): SpanJSON {
  const isRequest = span.op === 'http.client'
  const data = isRequest ? filterRequest(span.data) : {}
  const { 'http.request.method': method, 'server.address': host, 'url.path': path } = data
  return {
    trace_id: span.trace_id,
    span_id: span.span_id,
    parent_span_id: span.parent_span_id,
    start_timestamp: span.start_timestamp,
    timestamp: span.timestamp,
    op: operation(span.op),
    status: operation(span.status) ?? 'unknown',
    description:
      isRequest && host ? [method, `${host}${path}`].filter(Boolean).join(' ') : undefined,
    data,
  }
}

function filterTrace(event: Event): Event {
  const trace = event.contexts?.trace
  // `traceRoutes` gives every trace the pattern of its route. Any other name is a raw address.
  const isRoute = event.transaction_info?.source === 'route'
  return {
    ...commonFields(event),
    type: 'transaction',
    start_timestamp: event.start_timestamp,
    transaction: isRoute ? text(event.transaction) : 'unknown',
    transaction_info: { source: isRoute ? 'route' : 'custom' },
    contexts: {
      trace: trace && {
        trace_id: trace.trace_id,
        span_id: trace.span_id,
        parent_span_id: trace.parent_span_id,
        op: operation(trace.op),
        status: operation(trace.status),
      },
    },
    spans: event.spans?.map(filterSpan),
  }
}

/** Rebuilds what is sent from a list of allowed fields: a field added by the SDK never leaves. */
function filterEnvelope([, items]: Envelope): Envelope | undefined {
  for (const [{ type }, payload] of items) {
    if (type !== 'event' && type !== 'transaction') continue
    const event = payload as Event
    const filtered = type === 'event' ? filterError(event) : filterTrace(event)
    const headers = { event_id: filtered.event_id ?? '', sent_at: new Date().toISOString() }
    return [headers, [[{ type }, filtered]]]
  }
  return undefined
}

/**
 * The last step before the network, so that nothing can go around the filter. `beforeSend` is not
 * enough: the SDK skips it for its own errors, and it does not see the headers of the envelope.
 */
export function filteredTransport(makeTransport: MakeTransport): MakeTransport {
  return (options) => {
    const transport = makeTransport(options)
    return {
      flush: (timeout) => transport.flush(timeout),
      send: async (envelope) => {
        let filtered: Envelope | undefined
        try {
          filtered = filterEnvelope(envelope)
        } catch {
          // Dropped. The reason is not logged: it may quote the data.
        }
        return filtered ? transport.send(filtered) : {}
      },
    }
  }
}
