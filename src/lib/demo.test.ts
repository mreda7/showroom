import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { DEMO_TIMEOUT_MS, requestDemo } from '@/lib/demo'
import { supabase } from '@/lib/supabase'
import { DEMO_PREVIEW_URL, demoRequests, startAuthServer } from '@/test/auth-server'

const PHOTO = new Blob([new Uint8Array(500)], { type: 'image/jpeg' })

let server: ReturnType<typeof startAuthServer>

beforeEach(() => {
  server = startAuthServer()
})

afterEach(() => {
  vi.useRealTimers()
})

test('the photo and the decor are sent, and the preview comes back as its signed URL', async () => {
  const answer = await requestDemo(supabase, PHOTO, 'bright_studio')

  expect(answer).toEqual({ result: 'preview', url: DEMO_PREVIEW_URL })
  expect(demoRequests).toEqual([{ type: 'image/jpeg', decor: 'bright_studio', size: 500 }])
})

test.each([
  ['a demo already used', 429, 'demo_used', 'used'],
  ['two attempts already made', 429, 'demo_limit', 'used'],
  ['the daily cap', 503, 'daily_cap_reached', 'cap'],
  ['a failed generation', 502, 'generation_failed', 'failed'],
  ['an attempt in progress', 409, 'demo_in_progress', 'failed'],
  ['a demo turned off', 503, 'demo_unavailable', 'failed'],
  ['a server error', 500, 'unexpected', 'failed'],
  ['an invalid input', 400, 'invalid_input', 'refused'],
  ['a photo too large', 413, 'too_large', 'refused'],
  ['a photo of another type', 415, 'unsupported_type', 'refused'],
  ['an invalid image', 422, 'invalid_image', 'refused'],
] as const)('%s (%i %s) is "%s"', async (_, status, error, result) => {
  server.answerDemo({ status, body: { error } })

  expect(await requestDemo(supabase, PHOTO, 'modern_showroom')).toEqual({ result })
})

test('no network is a failure', async () => {
  server.answerDemo('offline')

  expect(await requestDemo(supabase, PHOTO, 'clean_outdoor')).toEqual({ result: 'failed' })
})

test.each([
  ['without a URL', {}],
  ['with a data URL', { previewUrl: 'data:image/jpeg;base64,AAAA' }],
  ['with a URL that is not one', { previewUrl: 'not a url' }],
])('a success %s is a failure', async (_, body) => {
  server.answerDemo({ status: 200, body })

  expect(await requestDemo(supabase, PHOTO, 'clean_outdoor')).toEqual({ result: 'failed' })
})

test('a preview signed with the internal host of the local stack is read from the project address', async () => {
  const path = '/storage/v1/object/sign/demo/attempt.jpg?token=demo-token'
  server.answerDemo({ status: 200, body: { previewUrl: `http://kong:8000${path}` } })

  expect(await requestDemo(supabase, PHOTO, 'clean_outdoor')).toEqual({
    result: 'preview',
    url: `https://project.example.test${path}`,
  })
})

test('a URL outside the signed objects of Storage is a failure', async () => {
  server.answerDemo({ status: 200, body: { previewUrl: 'https://elsewhere.example.test/a.jpg' } })

  expect(await requestDemo(supabase, PHOTO, 'clean_outdoor')).toEqual({ result: 'failed' })
})

test('the client gives up after 150 s', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  server.answerDemo('pending')
  let answer: unknown
  void requestDemo(supabase, PHOTO, 'clean_outdoor').then((value) => {
    answer = value
  })

  await vi.advanceTimersByTimeAsync(DEMO_TIMEOUT_MS - 1)
  expect(answer).toBeUndefined()
  await vi.advanceTimersByTimeAsync(1)
  await vi.waitFor(() => {
    expect(answer).toEqual({ result: 'failed' })
  })
  expect(DEMO_TIMEOUT_MS).toBe(150_000)
})

test('the page can stop the request', async () => {
  server.answerDemo('pending')
  const controller = new AbortController()
  const answer = requestDemo(supabase, PHOTO, 'clean_outdoor', controller.signal)

  controller.abort()
  expect(await answer).toEqual({ result: 'failed' })
})
