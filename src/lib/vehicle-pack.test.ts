import { beforeEach, expect, test } from 'vitest'

import { supabase } from '@/lib/supabase'
import { formatDay, startVehiclePack } from '@/lib/vehicle-pack'
import { openSession, packRequests, startAuthServer, VEHICLE_ID } from '@/test/auth-server'

const USER_ID = 'fictitious-user'
const RETRY = {
  idempotencyKey: '1d2c3b4a-5e6f-4a70-8b9c-0d1e2f3a4b5c',
  retryOf: VEHICLE_ID,
}

let server: ReturnType<typeof startAuthServer>

beforeEach(() => {
  server = startAuthServer()
  openSession()
})

test('a started pack gives its vehicle, for the user that the page asked', async () => {
  const answer = await startVehiclePack(supabase, RETRY, USER_ID)

  expect(answer).toEqual({ result: 'accepted', vehicleId: VEHICLE_ID })
  expect(packRequests).toEqual([{ owner: USER_ID, body: RETRY }])
})

test.each([
  [402, 'no_credit'],
  [422, 'photo_limit'],
  [403, 'unverified'],
  [503, 'generation_unavailable'],
  [429, 'rate_limited'],
  [409, 'photos_mismatch'],
  [403, 'foreign_path'],
  [410, 'photos_gone'],
] as const)('%i %s is a refusal with its code', async (status, code) => {
  server.answerPack({ status, body: { error: code } })

  expect(await startVehiclePack(supabase, RETRY, USER_ID)).toEqual({ result: code })
})

test('no answer is a network failure', async () => {
  server.answerPack('offline')

  expect(await startVehiclePack(supabase, RETRY, USER_ID)).toEqual({ result: 'network' })
})

test.each([
  ['an unknown code', { status: 409, body: { error: 'not_failed' } }, 'pack 409 not_failed'],
  ['a server error', { status: 500, body: { error: 'unexpected' } }, 'pack 500 unexpected'],
  ['a body without code', { status: 502, body: 'Bad gateway' }, 'pack 502'],
  ['a success without vehicle', { status: 200, body: {} }, 'pack without vehicle'],
])('%s is unexpected, with only the status and the code', async (_, answer, detail) => {
  server.answerPack(answer)

  expect(await startVehiclePack(supabase, RETRY, USER_ID)).toEqual({
    result: 'unexpected',
    detail,
  })
})

test.each([
  ['2026-12-15T23:30:00Z', '16 décembre 2026'],
  ['2026-12-15T22:59:59.999999+00:00', '15 décembre 2026'],
  ['2026-06-30T22:30:00Z', '1 juillet 2026'],
])('the day of %s in Paris is %s', (instant, day) => {
  expect(formatDay(instant)).toBe(day)
})
