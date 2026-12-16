import { act, fireEvent, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import {
  DEMO_PREVIEW_URL,
  demoCalls,
  demoRequests,
  openSession,
  startAuthServer,
} from '@/test/auth-server'
import { findTitle, open } from '@/test/open'
import { jpeg, stubPhotoBrowser } from '@/test/photos'

const TITLE = 'Essayer avec 1 photo'
const NOTICE =
  'Votre photo est envoyée à nos prestataires d’intelligence artificielle (OpenAI et Photoroom) pour créer l’aperçu. Nous ne gardons ni la photo ni l’aperçu plus de 24 heures. Ne photographiez pas de personnes.'
const INVITATION =
  'Créez votre compte pour obtenir vos photos sans filigrane, avec votre logo, et votre annonce.'
const FAILED = 'L’aperçu n’a pas pu être créé. Votre essai n’est pas utilisé.'
const REFUSED = 'Cette photo ne peut pas être utilisée. Essayez-en une autre.'
const USED = 'Vous avez déjà utilisé votre essai'
const CAP = 'Les essais du jour sont épuisés'

const ascii = (text: string) => [...text].map((letter) => letter.charCodeAt(0))
const GIF_BYTES = new Uint8Array(ascii('GIF89a'))
const HEIC_BYTES = new Uint8Array([0, 0, 0, 0x10, ...ascii('ftypheic'), 0, 0, 0, 0])

let server: ReturnType<typeof startAuthServer>

beforeEach(() => {
  server = startAuthServer()
  stubPhotoBrowser()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const photoInput = () => screen.getByLabelText('Choisir une photo')
const createButton = () => screen.getByRole('button', { name: 'Créer l’aperçu' })

/** Chooses a file, and waits until the page has prepared it. */
async function choose(file: File) {
  fireEvent.change(photoInput(), { target: { files: [file] } })
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

async function openDemo(address = '/essai') {
  const router = open(address)
  expect(await findTitle(TITLE)).toBeVisible()
  return router
}

/** Opens the demo, chooses a photo and "Studio Clair", and sends them. */
async function send(address?: string) {
  const router = await openDemo(address)
  await choose(jpeg())
  fireEvent.click(screen.getByRole('radio', { name: 'Studio Clair' }))
  fireEvent.click(createButton())
  return router
}

test('a guest sees the capture: a photo, a decor, the notice and the button', async () => {
  await openDemo()

  expect(document.title).toBe(`${TITLE} · ShowroomFlash`)
  const input = photoInput()
  expect(input).toHaveAttribute('type', 'file')
  expect(input).toHaveAttribute('accept', 'image/*')
  expect(input).not.toHaveAttribute('capture')
  const decors = screen.getByRole('radiogroup', { name: 'Décor' })
  expect(within(decors).getAllByRole('radio')).toHaveLength(3)
  for (const name of ['Showroom Moderne', 'Studio Clair', 'Parking Propre']) {
    expect(within(decors).getByRole('radio', { name })).not.toBeChecked()
  }
  expect(createButton()).toBeDisabled()
  expect(screen.queryByRole('navigation')).not.toBeInTheDocument()
})

test('the notice says where the photo goes, how long it is kept, and links the privacy policy', async () => {
  await openDemo()

  expect(screen.getByText(NOTICE, { exact: false })).toBeVisible()
  const link = screen.getByRole('link', { name: 'Politique de confidentialité' })
  expect(link).toHaveAttribute('href', '/confidentialite')
})

test('the button waits for both a photo and a decor', async () => {
  await openDemo()

  fireEvent.click(screen.getByRole('radio', { name: 'Parking Propre' }))
  expect(createButton()).toBeDisabled()
  await choose(jpeg())
  expect(createButton()).toBeEnabled()
})

test('the button also waits for a decor after the photo', async () => {
  await openDemo()

  await choose(jpeg())
  expect(createButton()).toBeDisabled()
})

test('a signed-in user goes to the application and never sees the demo', async () => {
  openSession()
  const router = open('/essai')

  expect(await findTitle('Nouveau véhicule')).toBeVisible()
  expect(screen.queryByRole('heading', { name: TITLE })).not.toBeInTheDocument()
  expect(router.state.location.pathname).toBe('/vehicules/nouveau')
})

test.each([
  [
    'an unsupported file',
    () => new File([GIF_BYTES], 'photo.jpg', { type: 'image/jpeg' }),
    'Format non pris en charge. Choisissez une photo JPEG, PNG ou WebP.',
    () => undefined,
  ],
  [
    'a HEIC that the browser cannot decode',
    () => new File([HEIC_BYTES], 'IMG_0001.HEIC', { type: 'image/heic' }),
    'Votre navigateur ne peut pas lire cette photo HEIC. Choisissez une photo JPEG, PNG ou WebP.',
    () => {
      vi.stubGlobal(
        'createImageBitmap',
        vi.fn(() => Promise.reject(new Error('decode'))),
      )
    },
  ],
  [
    'an unreadable photo',
    () => jpeg(),
    'Impossible de lire cette photo.',
    () => {
      vi.stubGlobal(
        'createImageBitmap',
        vi.fn(() => Promise.reject(new Error('decode'))),
      )
    },
  ],
  [
    'a photo too large',
    () => jpeg(),
    'Cette photo est trop lourde. Choisissez une autre photo.',
    () => {
      vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback) => {
        callback(new Blob([new Uint8Array(3_000_000)], { type: 'image/jpeg' }))
      })
    },
  ],
])('%s is refused in the capture, without any request', async (_, file, message, setUp) => {
  setUp()
  await openDemo()

  await choose(file())
  fireEvent.click(screen.getByRole('radio', { name: 'Studio Clair' }))

  expect(screen.getByRole('alert')).toHaveTextContent(message)
  expect(createButton()).toBeDisabled()
  expect(demoRequests).toEqual([])
})

test('while the preview is created, the controls are disabled and the focus is on the title', async () => {
  const release = server.holdDemo()
  await send()

  expect(await screen.findByRole('status')).toHaveTextContent('Création de l’aperçu…')
  expect(screen.getByRole('heading', { level: 1, name: TITLE })).toHaveFocus()
  expect(photoInput()).toBeDisabled()
  expect(createButton()).toBeDisabled()
  for (const radio of screen.getAllByRole('radio')) expect(radio).toBeDisabled()
  expect(demoRequests).toEqual([{ type: 'image/jpeg', decor: 'bright_studio', size: 500 }])

  await act(async () => {
    release()
    await Promise.resolve()
  })
  expect(await findTitle('Votre aperçu')).toBeVisible()
})

test('the result shows the watermarked preview from its URL and invites to sign up', async () => {
  const router = await send()

  expect(await findTitle('Votre aperçu')).toHaveFocus()
  expect(screen.getByRole('img', { name: 'Aperçu avec filigrane' })).toHaveAttribute(
    'src',
    DEMO_PREVIEW_URL,
  )
  expect(screen.getByText(INVITATION)).toBeVisible()
  const link = screen.getByRole('link', { name: 'Créer mon compte' })
  expect(link).toHaveAttribute('href', '/inscription')

  fireEvent.click(link)
  expect(await findTitle('Créer mon garage')).toBeVisible()
  expect(router.state.location.pathname).toBe('/inscription')
})

test.each(['demo_used', 'demo_limit'])(
  'a demo already used (429 %s) invites to sign up',
  async (error) => {
    server.answerDemo({ status: 429, body: { error } })
    await send()

    expect(await findTitle(USED)).toHaveFocus()
    expect(screen.getByText('Un essai par jour depuis une même connexion.')).toBeVisible()
    expect(screen.getByRole('link', { name: 'Créer mon compte' })).toHaveAttribute(
      'href',
      '/inscription',
    )
  },
)

test('the daily cap (503 daily_cap_reached) invites to come back or to sign up', async () => {
  server.answerDemo({ status: 503, body: { error: 'daily_cap_reached' } })
  await send()

  expect(await findTitle(CAP)).toHaveFocus()
  expect(screen.getByText('Revenez demain, ou créez votre compte.')).toBeVisible()
  expect(screen.getByRole('link', { name: 'Créer mon compte' })).toHaveAttribute(
    'href',
    '/inscription',
  )
})

test.each([
  ['502 generation_failed', { status: 502, body: { error: 'generation_failed' } }],
  ['409 demo_in_progress', { status: 409, body: { error: 'demo_in_progress' } }],
  ['503 demo_unavailable', { status: 503, body: { error: 'demo_unavailable' } }],
  ['500', { status: 500, body: { error: 'unexpected' } }],
  ['a network error', 'offline'],
] as const)(
  'a failure (%s) offers a retry, with the photo and the decor kept',
  async (_, answer) => {
    server.answerDemo(answer)
    await send()

    expect(await screen.findByRole('alert')).toHaveTextContent(FAILED)
    expect(screen.getByRole('heading', { level: 1, name: TITLE })).toHaveFocus()
    expect(screen.queryByRole('button', { name: 'Créer l’aperçu' })).not.toBeInTheDocument()

    server.answerDemo({ status: 200, body: { previewUrl: DEMO_PREVIEW_URL } })
    fireEvent.click(screen.getByRole('button', { name: 'Réessayer' }))
    expect(screen.getByRole('heading', { level: 1, name: TITLE })).toHaveFocus()
    expect(screen.getByRole('radio', { name: 'Studio Clair' })).toBeChecked()
    expect(createButton()).toBeEnabled()

    fireEvent.click(createButton())
    expect(await findTitle('Votre aperçu')).toBeVisible()
    expect(demoRequests).toHaveLength(2)
  },
)

test('offline, the request fails the same way', async () => {
  server.answerDemo('offline')
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  await send()

  expect(await screen.findByRole('alert')).toHaveTextContent(FAILED)
  expect(screen.getByRole('button', { name: 'Réessayer' })).toBeVisible()
})

test.each([400, 413, 415, 422])(
  'a photo that the server refuses (%i) is reported in the capture',
  async (status) => {
    server.answerDemo({ status, body: { error: 'refused' } })
    await send()

    expect(await screen.findByRole('alert')).toHaveTextContent(REFUSED)
    expect(screen.getByRole('heading', { level: 1, name: TITLE })).toHaveFocus()
    expect(photoInput()).toBeEnabled()
    expect(screen.queryByRole('button', { name: 'Réessayer' })).not.toBeInTheDocument()
  },
)

describe('the campaign of the address', () => {
  test('only its valid values go to the function, as query parameters', async () => {
    await send(
      '/essai?utm_source=Salon&utm_medium=bad%20value&utm_campaign=Stand-B12&utm_term=used+car&gclid=abc',
    )
    expect(await findTitle('Votre aperçu')).toBeVisible()

    expect(demoCalls).toHaveLength(1)
    const [call] = demoCalls
    expect(call?.query).toBe('?utm_source=salon&utm_campaign=stand-b12')
    // Never in a header, nor in the body: the body is the photo alone.
    const headers = JSON.stringify(call?.headers).toLowerCase()
    for (const value of ['salon', 'stand-b12', 'utm']) expect(headers).not.toContain(value)
    expect(demoRequests).toEqual([
      { type: 'image/jpeg', decor: 'bright_studio', size: expect.any(Number) as number },
    ])
  })

  test.each([
    ['without a campaign', '/essai'],
    ['with invalid values only', '/essai?utm_source=%40x&utm_medium=bad%20value'],
  ])('%s, the call is unchanged', async (_case, address) => {
    await send(address)
    expect(await findTitle('Votre aperçu')).toBeVisible()

    expect(demoCalls.map(({ query }) => query)).toEqual([''])
  })
})
