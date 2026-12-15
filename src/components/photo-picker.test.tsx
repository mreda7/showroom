import { fireEvent, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { type DraftPhoto, PhotoPicker } from '@/components/photo-picker'
import { reportError } from '@/lib/monitoring'
import { openSession, rawDeletes, rawUploadRequests, startAuthServer } from '@/test/auth-server'

vi.mock(import('@/lib/monitoring'), async (original) => ({
  ...(await original()),
  reportError: vi.fn(),
}))

const DRAFT_ID = '0b6f0c1e-58a4-4a37-9d43-0a4a8f6d2c11'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const USER_ID = 'fictitious-user'

const FORMAT = 'Format non pris en charge. Choisissez une photo JPEG, PNG ou WebP.'
const HEIC =
  'Votre navigateur ne peut pas lire cette photo HEIC. Choisissez une photo JPEG, PNG ou WebP.'
const UNREADABLE = 'Impossible de lire cette photo.'
const QUOTA = 'Trop de photos envoyées aujourd’hui. Réessayez demain.'
const FAILED = 'Échec de l’envoi'

let server: ReturnType<typeof startAuthServer>
let urls = 0

/** What the browser gives: the decoder and the canvas, which jsdom does not have. */
function stubBrowser() {
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(() => Promise.resolve({ width: 2048, height: 1536, close: vi.fn() })),
  )
  const context = { fillStyle: '', fillRect: vi.fn(), drawImage: vi.fn() }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    context as unknown as CanvasRenderingContext2D,
  )
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback) => {
    callback(new Blob([new Uint8Array(500)], { type: 'image/jpeg' }))
  })
  urls = 0
  URL.createObjectURL = vi.fn(() => `blob:preview-${++urls}`)
  URL.revokeObjectURL = vi.fn()
}

beforeEach(() => {
  server = startAuthServer()
  openSession()
  stubBrowser()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.mocked(reportError).mockClear()
})

const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1])
const ascii = (text: string) => [...text].map((char) => char.charCodeAt(0))
const HEIC_BYTES = new Uint8Array([0, 0, 0, 0x10, ...ascii('ftypheic'), 0, 0, 0, 0])

/** Named after a person, as a photo of a phone may be: the name must never leave the browser. */
const jpeg = (name = 'Jean Dupont.jpg') => new File([JPEG_BYTES], name, { type: 'image/jpeg' })

const uploaded = (index: number): DraftPhoto => ({
  id: `00000000-0000-4000-8000-00000000000${index}`,
  path: `${USER_ID}/${DRAFT_ID}/00000000-0000-4000-8000-00000000000${index}`,
  previewUrl: `blob:stored-${index}`,
  status: 'uploaded',
})

function Harness({ initial = [], limit = 4 }: { initial?: DraftPhoto[]; limit?: 4 | 6 }) {
  const [photos, setPhotos] = useState(initial)
  return (
    <PhotoPicker
      photos={photos}
      limit={limit}
      draftId={DRAFT_ID}
      userId={USER_ID}
      onChange={setPhotos}
    />
  )
}

const gallery = () => screen.getByRole('button', { name: 'Galerie' })
const camera = () => screen.getByRole('button', { name: 'Caméra' })
const galleryInput = () =>
  screen.getByLabelText<HTMLInputElement>('Choisir des photos dans la galerie')
const cameraInput = () => screen.getByLabelText<HTMLInputElement>('Prendre une photo')
const tiles = () => screen.queryAllByRole('img', { name: /^Photo \d+$/ })

function choose(...files: File[]) {
  fireEvent.change(galleryInput(), { target: { files } })
}

test('empty, it counts no photo and offers the camera and the gallery', () => {
  render(<Harness />)

  expect(screen.getByText('0/4 photos', { exact: true })).toHaveAttribute('aria-live', 'polite')
  expect(camera()).toBeEnabled()
  expect(gallery()).toBeEnabled()
  expect(tiles()).toEqual([])
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

test('the buttons open the camera and the gallery', () => {
  render(<Harness />)
  const takePhoto = vi.spyOn(cameraInput(), 'click')
  const pickPhotos = vi.spyOn(galleryInput(), 'click')

  fireEvent.click(camera())
  expect(takePhoto).toHaveBeenCalledTimes(1)
  fireEvent.click(gallery())
  expect(pickPhotos).toHaveBeenCalledTimes(1)

  expect(cameraInput()).toHaveAttribute('accept', 'image/*')
  expect(cameraInput()).toHaveAttribute('capture', 'environment')
  expect(cameraInput()).not.toHaveAttribute('multiple')
  expect(galleryInput()).toHaveAttribute('multiple')
  expect(galleryInput()).toHaveAttribute(
    'accept',
    'image/jpeg,image/png,image/webp,image/heic,image/heif',
  )
})

test('a chosen photo is fitted, oriented, then sent with the draft and a new photo ID', async () => {
  render(<Harness />)
  server.answerRawUploads('pending')
  choose(jpeg())

  expect(await screen.findByRole('status')).toHaveTextContent('Envoi…')
  expect(createImageBitmap).toHaveBeenCalledWith(expect.any(File), {
    imageOrientation: 'from-image',
  })
  expect(rawUploadRequests).toEqual([
    {
      type: 'image/jpeg',
      size: 500,
      owner: USER_ID,
      draftId: DRAFT_ID,
      photoId: expect.stringMatching(UUID) as string,
    },
  ])
  expect(screen.getByText('1/4 photos', { exact: true })).toBeVisible()
})

test('a sent photo shows its image', async () => {
  render(<Harness />)
  choose(jpeg())

  expect(await screen.findByRole('img', { name: 'Photo 1' })).toHaveAttribute(
    'src',
    'blob:preview-1',
  )
  expect(screen.queryByRole('status')).not.toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

test('two photos get two photo IDs', async () => {
  render(<Harness />)
  choose(jpeg('a.jpg'), jpeg('b.jpg'))

  expect(await screen.findByRole('img', { name: 'Photo 2' })).toBeVisible()
  const [first, second] = rawUploadRequests.map(({ photoId }) => photoId)
  expect(first).not.toBe(second)
  expect(screen.getByText('2/4 photos', { exact: true })).toBeVisible()
})

test.each([
  ['offline' as const],
  [{ status: 500, body: { error: 'unexpected' } }],
  [{ status: 401, body: { error: 'unauthorized' } }],
])('after the failure %j, the photo is sent again with the same photo ID', async (answer) => {
  render(<Harness />)
  server.answerRawUploads(answer)
  choose(jpeg())

  expect(await screen.findByRole('alert')).toHaveTextContent(FAILED)
  const retry = screen.getByRole('button', { name: 'Réessayer l’envoi de la photo 1' })
  fireEvent.click(retry)

  expect(await screen.findByRole('img', { name: 'Photo 1' })).toBeVisible()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  expect(rawUploadRequests).toHaveLength(2)
  expect(rawUploadRequests[1]?.photoId).toBe(rawUploadRequests[0]?.photoId)
  // Processed once: the retry sends the same file.
  expect(createImageBitmap).toHaveBeenCalledTimes(1)
  for (const [error] of vi.mocked(reportError).mock.calls) {
    expect(String(error)).not.toContain('Jean Dupont')
  }
})

test.each([[413], [415], [422]])('a %i shows the format message, without retry', async (status) => {
  render(<Harness />)
  server.answerRawUploads({ status, body: { error: 'refused' } })
  choose(jpeg())

  expect(await screen.findByRole('alert')).toHaveTextContent(FORMAT)
  expect(screen.queryByRole('button', { name: /^Réessayer/ })).not.toBeInTheDocument()
  expect(tiles()).toEqual([])
  expect(screen.getByText('0/4 photos', { exact: true })).toBeVisible()
})

test('a 429 says that the quota of the day is reached', async () => {
  render(<Harness />)
  server.answerRawUploads({ status: 429, body: { error: 'quota_exceeded' } })
  choose(jpeg())

  expect(await screen.findByRole('alert')).toHaveTextContent(QUOTA)
  expect(screen.queryByRole('button', { name: /^Réessayer/ })).not.toBeInTheDocument()
  expect(tiles()).toEqual([])
})

test('an unsupported file is refused from its bytes, without any request', async () => {
  render(<Harness />)
  const gif = new File([new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61])], 'photo.jpg', {
    type: 'image/jpeg',
  })
  choose(gif)

  expect(await screen.findByRole('alert')).toHaveTextContent(FORMAT)
  expect(rawUploadRequests).toEqual([])
  expect(createImageBitmap).not.toHaveBeenCalled()
  expect(tiles()).toEqual([])
  expect(screen.getByText('0/4 photos', { exact: true })).toBeVisible()
  expect(reportError).not.toHaveBeenCalled()
})

test('a HEIC that the browser cannot decode gets its own message', async () => {
  vi.mocked(createImageBitmap).mockRejectedValue(
    new DOMException('No decoder', 'InvalidStateError'),
  )
  render(<Harness />)
  choose(new File([HEIC_BYTES], 'IMG_0001.HEIC', { type: 'image/heic' }))

  expect(await screen.findByRole('alert')).toHaveTextContent(HEIC)
  expect(rawUploadRequests).toEqual([])
  expect(tiles()).toEqual([])
  expect(gallery()).toBeEnabled()
})

test('a HEIC that the browser decodes is sent as a JPEG', async () => {
  render(<Harness />)
  choose(new File([HEIC_BYTES], 'IMG_0001.HEIC', { type: 'image/heic' }))

  expect(await screen.findByRole('img', { name: 'Photo 1' })).toBeVisible()
  expect(rawUploadRequests.map(({ type }) => type)).toEqual(['image/jpeg'])
})

test('a photo that cannot be decoded is reported without its name', async () => {
  vi.mocked(createImageBitmap).mockRejectedValue(
    new DOMException('Jean Dupont.jpg', 'EncodingError'),
  )
  render(<Harness />)
  choose(jpeg())

  expect(await screen.findByRole('alert')).toHaveTextContent(UNREADABLE)
  expect(rawUploadRequests).toEqual([])
  expect(reportError).toHaveBeenCalledTimes(1)
  const report = vi.mocked(reportError).mock.calls[0]?.[0]
  expect(report).toBeInstanceOf(Error)
  expect(String(report)).not.toContain('Jean Dupont')
  expect(String((report as Error).stack)).not.toContain('Jean Dupont')
})

test('a refused or cancelled camera adds nothing, says nothing, and leaves the gallery', () => {
  render(<Harness />)
  fireEvent.change(cameraInput(), { target: { files: [] } })

  expect(tiles()).toEqual([])
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  expect(screen.getByText('0/4 photos', { exact: true })).toBeVisible()
  expect(gallery()).toBeEnabled()
  expect(camera()).toBeEnabled()
})

test('a photo of the camera is sent as one of the gallery', async () => {
  render(<Harness />)
  fireEvent.change(cameraInput(), { target: { files: [jpeg('image.jpg')] } })

  expect(await screen.findByRole('img', { name: 'Photo 1' })).toBeVisible()
  expect(rawUploadRequests).toHaveLength(1)
})

test('at the limit, the camera and the gallery are disabled', async () => {
  render(<Harness initial={[uploaded(1), uploaded(2), uploaded(3)]} />)
  expect(screen.queryByText('Limite de 4 photos atteinte.')).not.toBeInTheDocument()
  choose(jpeg())

  expect(await screen.findByText('Limite de 4 photos atteinte.')).toBeVisible()
  expect(screen.getByText('4/4 photos', { exact: true })).toBeVisible()
  expect(camera()).toBeDisabled()
  expect(gallery()).toBeDisabled()
})

test('the limit of a garage with a subscription is 6', () => {
  render(<Harness limit={6} initial={[uploaded(1), uploaded(2), uploaded(3), uploaded(4)]} />)

  expect(screen.getByText('4/6 photos', { exact: true })).toBeVisible()
  expect(gallery()).toBeEnabled()
})

test('a selection beyond the free places keeps the first files', async () => {
  render(<Harness initial={[uploaded(1), uploaded(2)]} />)
  const files = [jpeg('a.jpg'), jpeg('b.jpg'), jpeg('c.jpg')]
  choose(...files)

  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Seules les 2 premières photos ont été ajoutées : limite de 4 photos.',
  )
  expect(await screen.findByRole('img', { name: 'Photo 4' })).toBeVisible()
  expect(vi.mocked(createImageBitmap).mock.calls.map(([file]) => (file as File).name)).toEqual([
    'a.jpg',
    'b.jpg',
  ])
  expect(rawUploadRequests).toHaveLength(2)
  expect(tiles()).toHaveLength(4)
})

test('a removed photo disappears at once, its object is deleted, and the focus moves on', async () => {
  render(<Harness initial={[uploaded(1), uploaded(2)]} />)
  fireEvent.click(screen.getByRole('button', { name: 'Retirer la photo 1' }))

  expect(tiles()).toHaveLength(1)
  expect(screen.getByText('1/4 photos', { exact: true })).toBeVisible()
  expect(screen.getByRole('button', { name: 'Retirer la photo 1' })).toHaveFocus()
  await vi.waitFor(() => {
    expect(rawDeletes).toEqual([uploaded(1).path])
  })

  fireEvent.click(screen.getByRole('button', { name: 'Retirer la photo 1' }))
  expect(tiles()).toEqual([])
  expect(gallery()).toHaveFocus()
})

test('removing the last photo moves the focus to the gallery', () => {
  render(<Harness initial={[uploaded(1), uploaded(2)]} />)
  fireEvent.click(screen.getByRole('button', { name: 'Retirer la photo 2' }))

  expect(gallery()).toHaveFocus()
})

test('a failed deletion is silent', async () => {
  server.answerRawDelete({ status: 500, body: { error: 'unexpected' } })
  render(<Harness initial={[uploaded(1)]} />)
  fireEvent.click(screen.getByRole('button', { name: 'Retirer la photo 1' }))

  await vi.waitFor(() => {
    expect(rawDeletes).toHaveLength(1)
  })
  expect(tiles()).toEqual([])
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

test('a failed photo can be removed, without any deletion', async () => {
  render(<Harness />)
  server.answerRawUploads('offline')
  choose(jpeg())
  const tile = (await screen.findByText(FAILED)).closest('li')
  expect(tile).not.toBeNull()
  fireEvent.click(within(tile as HTMLElement).getByRole('button', { name: 'Retirer la photo 1' }))

  expect(screen.queryByText(FAILED)).not.toBeInTheDocument()
  expect(rawDeletes).toEqual([])
})

test('the previews that it created are revoked on removal and when it goes away', async () => {
  const { unmount } = render(<Harness initial={[uploaded(1)]} />)
  choose(jpeg('a.jpg'), jpeg('b.jpg'))
  await screen.findByRole('img', { name: 'Photo 3' })

  fireEvent.click(screen.getByRole('button', { name: 'Retirer la photo 2' }))
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:preview-1')

  unmount()
  expect(
    vi
      .mocked(URL.revokeObjectURL)
      .mock.calls.map(([url]) => url)
      .sort(),
  ).toEqual(['blob:preview-1', 'blob:preview-2'])
})
