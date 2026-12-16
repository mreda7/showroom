import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { unzipSync } from 'fflate'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { VehicleDownloads } from '@/components/vehicle-downloads'
import {
  openSession,
  outputBytes,
  outputFetches,
  outputSignRequests,
  startAuthServer,
  VEHICLE_ID,
} from '@/test/auth-server'

const OUTPUTS = [`fictitious-user/${VEHICLE_ID}/0.jpg`, `fictitious-user/${VEHICLE_ID}/1.jpg`]
const FAILED = 'Le téléchargement a échoué. Réessayez.'
const OBJECT_URL = 'blob:https://app.example.test/zip'

let server: ReturnType<typeof startAuthServer>
/** What the page saved through a link: its address and the name that it asked for. */
let saved: { href: string; download: string }[]
let zips: Blob[]

beforeEach(() => {
  server = startAuthServer()
  openSession()
  saved = []
  zips = []
  // The browser saves what a link points to; jsdom does not.
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    saved.push({ href: this.href, download: this.download })
  })
  // jsdom has no object URLs; the class itself stays, as the client needs it.
  URL.createObjectURL = vi.fn((blob: Blob) => {
    zips.push(blob)
    return OBJECT_URL
  })
  URL.revokeObjectURL = vi.fn()
})

afterEach(() => {
  vi.restoreAllMocks()
})

const all = () => screen.getByRole('button', { name: /^(Tout télécharger|Préparation…)$/ })

test('nothing is signed before a click', () => {
  render(<VehicleDownloads paths={OUTPUTS} />)

  expect(screen.getByRole('button', { name: 'Télécharger la photo 1' })).toBeEnabled()
  expect(screen.getByRole('button', { name: 'Télécharger la photo 2' })).toBeEnabled()
  expect(screen.getByRole('button', { name: 'Tout télécharger' })).toBeEnabled()
  expect(outputSignRequests).toEqual([])
})

test('one photo opens a 60 s signed URL that downloads it under its number', async () => {
  render(<VehicleDownloads paths={OUTPUTS} />)

  fireEvent.click(screen.getByRole('button', { name: 'Télécharger la photo 2' }))

  await waitFor(() => {
    expect(saved).toHaveLength(1)
  })
  expect(outputSignRequests).toEqual([{ path: OUTPUTS[1], expiresIn: 60 }])
  const url = new URL(saved[0]?.href ?? '')
  expect(url.pathname).toBe(`/storage/v1/object/sign/showroom-outputs/${OUTPUTS[1]}`)
  expect(url.searchParams.get('download')).toBe('showroomflash-2.jpg')
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

test('a photo that cannot be signed shows the failure and opens nothing', async () => {
  server.answerNextOutputSigns({
    status: 400,
    body: { statusCode: '404', error: 'not_found', message: 'Object not found' },
  })
  render(<VehicleDownloads paths={OUTPUTS} />)

  fireEvent.click(screen.getByRole('button', { name: 'Télécharger la photo 1' }))

  expect(await screen.findByRole('alert')).toHaveTextContent(FAILED)
  expect(saved).toEqual([])
})

test('a photo without network shows the failure', async () => {
  server.answerNextOutputSigns('offline')
  render(<VehicleDownloads paths={OUTPUTS} />)

  fireEvent.click(screen.getByRole('button', { name: 'Télécharger la photo 1' }))

  expect(await screen.findByRole('alert')).toHaveTextContent(FAILED)
  expect(saved).toEqual([])
})

test('all photos are saved in one ZIP, and its address is revoked afterwards', async () => {
  render(<VehicleDownloads paths={OUTPUTS} />)

  fireEvent.click(all())

  await waitFor(() => {
    expect(saved).toEqual([{ href: OBJECT_URL, download: 'showroomflash-photos.zip' }])
  })
  expect(outputSignRequests).toEqual(OUTPUTS.map((path) => ({ path, expiresIn: 60 })))
  expect(outputFetches).toEqual(OUTPUTS)
  const zip = zips[0]
  if (!zip) throw new Error('No ZIP')
  const entries = unzipSync(new Uint8Array(await zip.arrayBuffer()))
  // As text: the bytes come from another realm than the expected ones.
  const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes)
  expect(Object.keys(entries)).toEqual(['showroomflash-1.jpg', 'showroomflash-2.jpg'])
  expect(decode(entries['showroomflash-1.jpg'])).toBe(decode(outputBytes(OUTPUTS[0] ?? '')))
  expect(decode(entries['showroomflash-2.jpg'])).toBe(decode(outputBytes(OUTPUTS[1] ?? '')))
  await waitFor(() => {
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(OBJECT_URL)
  })
  expect(all()).toHaveAccessibleName('Tout télécharger')
  expect(all()).toBeEnabled()
})

test('the ZIP button is disabled and says so while the photos are prepared', async () => {
  const release = server.holdOutputFetches()
  render(<VehicleDownloads paths={OUTPUTS} />)

  fireEvent.click(all())

  await waitFor(() => {
    expect(outputFetches).toHaveLength(2)
  })
  expect(all()).toHaveAccessibleName('Préparation…')
  expect(all()).toBeDisabled()
  release()
  await waitFor(() => {
    expect(all()).toHaveAccessibleName('Tout télécharger')
  })
  expect(all()).toBeEnabled()
})

test('a photo that cannot be fetched shows the failure and saves nothing', async () => {
  server.failOutputFetch(OUTPUTS[1] ?? '', { status: 400, body: { error: 'not_found' } })
  render(<VehicleDownloads paths={OUTPUTS} />)

  fireEvent.click(all())

  expect(await screen.findByRole('alert')).toHaveTextContent(FAILED)
  expect(saved).toEqual([])
  expect(URL.createObjectURL).not.toHaveBeenCalled()
  expect(all()).toBeEnabled()
})

test('a photo that cannot be signed for the ZIP shows the failure and saves nothing', async () => {
  server.answerNextOutputSigns({ status: 200, body: {} }, 'offline')
  render(<VehicleDownloads paths={OUTPUTS} />)

  fireEvent.click(all())

  expect(await screen.findByRole('alert')).toHaveTextContent(FAILED)
  expect(saved).toEqual([])
  expect(URL.createObjectURL).not.toHaveBeenCalled()
})

test('a new try clears the failure', async () => {
  server.answerNextOutputSigns('offline')
  render(<VehicleDownloads paths={OUTPUTS} />)
  fireEvent.click(screen.getByRole('button', { name: 'Télécharger la photo 1' }))
  await screen.findByRole('alert')

  fireEvent.click(screen.getByRole('button', { name: 'Télécharger la photo 1' }))

  await waitFor(() => {
    expect(saved).toHaveLength(1)
  })
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})
