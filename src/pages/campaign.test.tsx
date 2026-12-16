import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { StrictMode } from 'react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { reportError } from '@/lib/monitoring'
import { supabase } from '@/lib/supabase'
import { routes } from '@/routes'
import { openSession, refusal, requests, startAuthServer } from '@/test/auth-server'
import { findTitle, open } from '@/test/open'

vi.mock(import('@/lib/monitoring'), async (original) => ({
  ...(await original()),
  reportError: vi.fn(),
}))

/** Fictitious values, with an invalid one and parameters that are never kept. */
const ADDRESS_QUERY =
  '?utm_campaign=Spring-Sale&utm_term=used+car&utm_medium=print&gclid=abc&utm_source=salon&utm_content=%40x'
const KEPT = '?utm_source=salon&utm_medium=print&utm_campaign=spring-sale'
const UTM = { utm_source: 'salon', utm_medium: 'print', utm_campaign: 'spring-sale' }

let server: ReturnType<typeof startAuthServer>

beforeEach(() => {
  server = startAuthServer()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.mocked(reportError).mockClear()
})

const href = (name: string) => screen.getByRole('link', { name }).getAttribute('href')

describe('the links carry the campaign of the address', () => {
  const LINKS = [
    ['/', 'Du parking au showroom en 2 minutes.', 'Commencer', '/inscription'],
    ['/', 'Du parking au showroom en 2 minutes.', 'Déjà inscrit ? Se connecter', '/connexion'],
    ['/inscription', 'Créer mon garage', 'Déjà inscrit ? Se connecter', '/connexion'],
    ['/connexion', 'Connexion', 'Pas encore de compte ? Créer mon garage', '/inscription'],
  ] as const

  test.each(LINKS)(
    '%s: "%s" › "%s" keeps exactly the valid values',
    async (page, title, name, to) => {
      open(`${page}${ADDRESS_QUERY}`)
      await findTitle(title)

      expect(href(name)).toBe(`${to}${KEPT}`)
    },
  )

  test.each(LINKS)(
    '%s: "%s" › "%s" stays as it is without a campaign',
    async (page, title, name, to) => {
      open(page)
      await findTitle(title)

      expect(href(name)).toBe(to)
    },
  )

  test.each(LINKS)(
    '%s: "%s" › "%s" forwards neither invalid values nor other parameters',
    async (page, title, name, to) => {
      open(`${page}?utm_source=%40salon&utm_term=x&gclid=abc&next=%2Fvehicules`)
      await findTitle(title)

      expect(href(name)).toBe(to)
    },
  )

  test('"Commencer" opens the sign-up with the campaign', async () => {
    const router = open(`/${ADDRESS_QUERY}`)
    fireEvent.click(await screen.findByRole('link', { name: 'Commencer' }))

    expect(await findTitle('Créer mon garage')).toBeVisible()
    expect(router.state.location).toMatchObject({ pathname: '/inscription', search: KEPT })
  })
})

describe('the email sign-up', () => {
  async function signUp(address: string) {
    server.acceptSignUp()
    open(address)
    await findTitle('Créer mon garage')
    fireEvent.change(screen.getByLabelText('Nom du garage'), { target: { value: 'Garage Test' } })
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'owner@example.test' } })
    fireEvent.change(screen.getByLabelText('Mot de passe'), {
      target: { value: 'ten characters' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Créer mon compte' }))
    expect(await findTitle('Vérifiez vos emails')).toBeVisible()
    return requests.find(({ path }) => path === '/signup')?.body
  }

  test('sends the valid values with the account', async () => {
    expect(await signUp(`/inscription${ADDRESS_QUERY}`)).toMatchObject({
      data: { garage_name: 'Garage Test', utm: UTM },
    })
  })

  test.each([
    ['without a campaign', '/inscription'],
    ['with invalid values only', '/inscription?utm_source=%40&utm_medium=a+b&utm_term=x'],
  ])('sends no utm %s', async (_case, address) => {
    const body = await signUp(address)

    expect(body).toMatchObject({ data: { garage_name: 'Garage Test' } })
    expect(body?.data).toEqual({ garage_name: 'Garage Test' })
  })

  test('leaves nothing of the campaign on the device', async () => {
    document.cookie = 'unrelated=1'
    open(`/${ADDRESS_QUERY}`)
    fireEvent.click(await screen.findByRole('link', { name: 'Commencer' }))
    await findTitle('Créer mon garage')
    cleanup()
    await signUp(`/inscription${KEPT}`)

    const stored = [
      ...Object.entries(localStorage),
      ...Object.entries(sessionStorage),
      [document.cookie],
    ].flat()
    for (const value of Object.values(UTM)) {
      expect(stored.filter((text) => text.includes(value))).toEqual([])
    }
    expect(stored.filter((text) => /utm|campaign/i.test(text))).toEqual([])
  })
})

describe('Google', () => {
  test.each(['/connexion', '/inscription'])(
    '%s asks Google to come back with the valid values',
    async (page) => {
      const leave = vi
        .spyOn(supabase.auth, 'signInWithOAuth')
        .mockResolvedValue({ data: { provider: 'google', url: '', flowId: null }, error: null })
      server.offerGoogle()
      open(`${page}${ADDRESS_QUERY}`)
      fireEvent.click(await screen.findByRole('button', { name: 'Continuer avec Google' }))

      await screen.findByRole('button', { name: 'Ouverture de Google…' })
      expect(leave.mock.calls).toEqual([
        [
          {
            provider: 'google',
            options: { redirectTo: `${window.location.origin}${page}${KEPT}` },
          },
        ],
      ])
    },
  )

  const userUpdates = () => requests.filter(({ path }) => path === '/user')

  /** The return of a first sign-in with Google, in strict mode: effects run twice. */
  async function comeBack(address: string) {
    server.setGarage(null)
    openSession()
    const router = createMemoryRouter(routes, { initialEntries: [address] })
    render(
      <StrictMode>
        <RouterProvider router={router} />
      </StrictMode>,
    )
    expect(await findTitle('Nom de votre garage')).toBeVisible()
    return router
  }

  test('the garage-name step sends the valid values of the first address, once', async () => {
    server.answer({ status: 200, body: { id: 'fictitious-user', aud: 'authenticated' } })
    await comeBack(`/connexion${ADDRESS_QUERY}&code=opaque-code`)

    await vi.waitFor(() => expect(userUpdates()).toHaveLength(1))
    expect(userUpdates()[0]?.body).toEqual({ data: { utm: UTM } })
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
    expect(userUpdates()).toHaveLength(1)
  })

  test.each([
    ['without a campaign', '/connexion?code=opaque-code'],
    ['with invalid values only', '/connexion?utm_source=%40&utm_term=x&code=opaque-code'],
  ])('the garage-name step sends nothing %s', async (_case, address) => {
    await comeBack(address)
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))

    expect(userUpdates()).toEqual([])
  })

  async function expectIgnored() {
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Nom du garage')).toBeEnabled()
    expect(reportError).not.toHaveBeenCalled()
  }

  test('a refusal of the server is ignored silently', async () => {
    server.answer(refusal(500, 'unexpected_failure'))
    await comeBack(`/connexion${KEPT}&code=opaque-code`)
    await vi.waitFor(() => expect(userUpdates()).toHaveLength(1))

    await expectIgnored()
  })

  test('a request that fails is ignored silently', async () => {
    const update = vi
      .spyOn(supabase.auth, 'updateUser')
      .mockRejectedValue(new TypeError('Failed to fetch'))
    await comeBack(`/connexion${KEPT}&code=opaque-code`)
    await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(1))

    await expectIgnored()
  })
})
