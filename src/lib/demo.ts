import { FunctionsHttpError, type SupabaseClient } from '@supabase/supabase-js'

import type { Campaign } from '@/lib/campaign'
import { supabaseUrl } from '@/lib/supabase'
import type { Decor } from '@/lib/vehicle-draft'

/** The function stops at 140 s, then stores the preview: the client waits a little longer. */
export const DEMO_TIMEOUT_MS = 150_000

export type DemoAnswer =
  /** A 60 s signed URL of the watermarked preview. */
  | { result: 'preview'; url: string }
  /** This connection already had its demo, or its two attempts. */
  | { result: 'used' }
  /** Every demo of the last 24 hours is used. */
  | { result: 'cap' }
  /** The server cannot use this photo: sending it again fails too. */
  | { result: 'refused' }
  /** Anything else: the demo is not used, a retry may work. */
  | { result: 'failed' }

const REFUSED_STATUSES = [400, 413, 415, 422]

/** The signed objects of Storage. */
const SIGNED_PATH = '/storage/v1/object/sign/'

/**
 * The signed URL of the preview, on the project address that the browser uses: the function signs it
 * with its own view of the project (`http://kong:8000` on the local stack). Only a Storage URL is kept,
 * so the preview is never shown from a `data:` URL or another host.
 */
function previewAddress(value: unknown): string | null {
  if (typeof value !== 'string' || !URL.canParse(value)) return null
  const { protocol, pathname, search } = new URL(value)
  if ((protocol !== 'https:' && protocol !== 'http:') || !pathname.startsWith(SIGNED_PATH)) {
    return null
  }
  return new URL(`${pathname}${search}`, supabaseUrl).href
}

async function readFailure(error: FunctionsHttpError): Promise<DemoAnswer> {
  const response = error.context as Response
  const code = await response
    .json()
    .then((answer: unknown) => (answer as { error?: unknown } | null)?.error)
    .catch(() => undefined)
  if (response.status === 429 && (code === 'demo_used' || code === 'demo_limit')) {
    return { result: 'used' }
  }
  if (response.status === 503 && code === 'daily_cap_reached') return { result: 'cap' }
  if (REFUSED_STATUSES.includes(response.status)) return { result: 'refused' }
  return { result: 'failed' }
}

/**
 * Sends one prepared photo and a decor to the anonymous function `demo-preview`, which answers once the
 * watermarked preview is ready. Gives up after `DEMO_TIMEOUT_MS`, or when `signal` aborts. Nothing is
 * logged: neither the photo nor the URL. The campaign of the address goes as query parameters only:
 * without one, the call is unchanged.
 */
export async function requestDemo(
  client: SupabaseClient,
  photo: Blob,
  decor: Decor,
  signal?: AbortSignal,
  campaign?: Campaign,
): Promise<DemoAnswer> {
  const controller = new AbortController()
  const stop = () => {
    controller.abort()
  }
  const timer = setTimeout(stop, DEMO_TIMEOUT_MS)
  if (signal?.aborted) stop()
  signal?.addEventListener('abort', stop)
  try {
    const query = campaign ? `?${new URLSearchParams(campaign).toString()}` : ''
    const { data, error } = await client.functions.invoke<{ previewUrl?: unknown }>(
      `demo-preview${query}`,
      {
        body: photo,
        headers: { 'Content-Type': 'image/jpeg', 'X-Demo-Decor': decor },
        signal: controller.signal,
      },
    )
    if (error instanceof FunctionsHttpError) return await readFailure(error)
    if (error) return { result: 'failed' }
    const url = previewAddress(data?.previewUrl)
    return url ? { result: 'preview', url } : { result: 'failed' }
  } catch {
    return { result: 'failed' }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', stop)
  }
}
