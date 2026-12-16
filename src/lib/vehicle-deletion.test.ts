import { beforeEach, expect, test } from 'vitest'

import { supabase } from '@/lib/supabase'
import { deleteVehicle } from '@/lib/vehicle-deletion'
import { deleteVehicleRequests, openSession, startAuthServer, VEHICLE_ID } from '@/test/auth-server'

let server: ReturnType<typeof startAuthServer>

beforeEach(() => {
  server = startAuthServer()
  openSession()
})

test('a deleted vehicle is accepted, and only its id is sent', async () => {
  expect(await deleteVehicle(supabase, VEHICLE_ID)).toEqual({ result: 'accepted' })
  expect(deleteVehicleRequests).toEqual([{ vehicleId: VEHICLE_ID }])
})

test('a vehicle already deleted, 404, counts as deleted', async () => {
  server.answerDeleteVehicle({ status: 404, body: { error: 'not_found' } })

  expect(await deleteVehicle(supabase, VEHICLE_ID)).toEqual({ result: 'accepted' })
})

test('a vehicle still processing, 409, is refused', async () => {
  server.answerDeleteVehicle({ status: 409, body: { error: 'processing' } })

  expect(await deleteVehicle(supabase, VEHICLE_ID)).toEqual({ result: 'processing' })
})

test('no answer is a network failure', async () => {
  server.answerDeleteVehicle('offline')

  expect(await deleteVehicle(supabase, VEHICLE_ID)).toEqual({ result: 'network' })
})

test.each([
  ['a server error', { status: 500, body: { error: 'unexpected' } }, 'delete vehicle 500'],
  ['an invalid request', { status: 400, body: { error: 'invalid_request' } }, 'delete vehicle 400'],
  ['a refused session', { status: 401, body: { error: 'unauthorized' } }, 'delete vehicle 401'],
  ['a 200 for another vehicle', { status: 200, body: { deleted: 'other' } }, 'delete vehicle body'],
])('%s is unexpected, with its status only', async (_, answer, detail) => {
  server.answerDeleteVehicle(answer)

  expect(await deleteVehicle(supabase, VEHICLE_ID)).toEqual({ result: 'unexpected', detail })
})
