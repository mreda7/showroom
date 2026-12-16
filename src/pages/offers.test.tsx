import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { reportError } from '@/lib/monitoring'
import {
  CHECKOUT_URL,
  checkoutRequests,
  offerList,
  offerRequests,
  openSession,
  startAuthServer,
  subscriptionRequests,
  subscriptionRows,
} from '@/test/auth-server'
import { findTitle, open } from '@/test/open'

vi.mock(import('@/lib/monitoring'), async (original) => ({
  ...(await original()),
  reportError: vi.fn(),
}))

const TITLE = 'Offres'
const LOADING = 'Chargement des offres…'
const LOAD_ERROR = 'Les offres sont momentanément indisponibles.'
const CANCELLED = 'Paiement annulé. Aucun montant n’a été prélevé.'
const CHOOSE = 'Choisir le Pack Découverte'
const UNEXPECTED = 'Une erreur est survenue. Réessayez.'
const TERMS = 'En choisissant une offre, vous acceptez les conditions de vente.'

/**
 * The amounts as the page shows them; those of `OFFER_ROWS` are fictitious. `toHaveTextContent`
 * collapses the no-break spaces of `Intl` into spaces, so the expected text does too.
 */
const euros = (cents: number) =>
  new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' })
    .format(cents / 100)
    .replace(/\s/g, ' ')

let server: ReturnType<typeof startAuthServer>
let assign: ReturnType<typeof vi.fn>

beforeEach(() => {
  server = startAuthServer()
  openSession()
  assign = vi.fn()
  vi.stubGlobal('location', { ...window.location, assign })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.mocked(reportError).mockClear()
})

const card = (name: string) => screen.getByRole('region', { name })
const queryCard = (name: string) => screen.queryByRole('region', { name })
const choose = () => screen.getByRole('button', { name: CHOOSE })

/** Opens the page, and waits for the offers. */
async function openOffers(address = '/offres') {
  const router = open(address)
  await findTitle(TITLE)
  await screen.findByRole('region', { name: 'Starter' })
  return router
}

test('while the offers load, the page says so', async () => {
  server.answerOffers('pending')
  open('/offres')

  expect(await screen.findByText(LOADING)).toHaveAttribute('role', 'status')
  expect(queryCard('Starter')).not.toBeInTheDocument()
})

test('the focus starts on the heading', async () => {
  open('/offres')

  await waitFor(() => {
    expect(screen.getByRole('heading', { level: 1, name: TITLE })).toHaveFocus()
  })
})

test('the offers are shown in order, with the amounts excl. and incl. VAT that the server gives', async () => {
  await openOffers()

  const names = screen
    .getAllByRole('region')
    .map((region) => within(region).getByRole('heading', { level: 2 }).textContent)
  expect(names).toEqual(['Pack Découverte', 'Starter', 'Pro'])
  expect(offerRequests).toHaveLength(1)

  const discovery = card('Pack Découverte')
  expect(discovery).toHaveTextContent('7 packs')
  expect(discovery).toHaveTextContent(`${euros(1234)} HT`)
  expect(discovery).toHaveTextContent(`${euros(1481)} TTC`)
  expect(discovery).toHaveTextContent('Sans expiration · 6 photos par pack')
  expect(discovery).not.toHaveTextContent('/ mois')
  expect(within(discovery).getByRole('button', { name: CHOOSE })).toBeEnabled()

  const starter = card('Starter')
  expect(starter).toHaveTextContent('11 packs')
  expect(starter).toHaveTextContent(`${euros(4321)} HT`)
  expect(starter).toHaveTextContent(`${euros(5185)} TTC`)
  expect(starter).toHaveTextContent('/ mois')
  expect(starter).not.toHaveTextContent('Sans expiration')

  const pro = card('Pro')
  expect(pro).toHaveTextContent('33 packs')
  expect(pro).toHaveTextContent(`${euros(9876)} HT`)
  expect(pro).toHaveTextContent(`${euros(11851)} TTC`)
  expect(pro).toHaveTextContent('/ mois')
})

test('the offers follow the order Discovery, Starter, Pro whatever the order of the answer', async () => {
  const { body } = offerList()
  server.answerOffers({ status: 200, body: { offers: [...body.offers].reverse() } })
  await openOffers()

  const names = screen
    .getAllByRole('region')
    .map((region) => within(region).getByRole('heading', { level: 2 }).textContent)
  expect(names).toEqual(['Pack Découverte', 'Starter', 'Pro'])
})

test('the subscriptions are disabled, and the reason is read with their button', async () => {
  await openOffers()

  for (const name of ['Starter', 'Pro']) {
    const button = within(card(name)).getByRole('button')
    expect(button).toHaveAccessibleName('Bientôt disponible')
    expect(button).toBeDisabled()
    expect(button.getAttribute('aria-describedby')).toBeTruthy()
    expect(button).toHaveAccessibleDescription(/\S/)
  }
})

test('a Discovery Pack already bought is not offered', async () => {
  server.answerOffers(offerList({ discovery: { available: false } }))
  await openOffers()

  expect(queryCard('Pack Découverte')).not.toBeInTheDocument()
  expect(screen.queryByText('Pack Découverte')).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: CHOOSE })).not.toBeInTheDocument()
  expect(card('Starter')).toBeVisible()
  expect(card('Pro')).toBeVisible()
})

test('a plan without a Price is shown unavailable, without amounts, beside the other offers', async () => {
  const unpriced = { credits: null, interval: null, amountExclVat: null, amountInclVat: null }
  server.answerOffers(offerList({ pro: { ...unpriced, available: false } }))
  await openOffers()

  const pro = card('Pro')
  expect(pro).not.toHaveTextContent('packs')
  expect(pro).not.toHaveTextContent('HT')
  expect(pro).not.toHaveTextContent('TTC')
  expect(within(pro).getByRole('button')).toBeDisabled()
  expect(card('Starter')).toHaveTextContent(`${euros(4321)} HT`)
  expect(choose()).toBeEnabled()
  expect(reportError).not.toHaveBeenCalled()
})

test('the terms of sale are linked below the offers', async () => {
  await openOffers()

  expect(screen.getByText(/En choisissant une offre/)).toHaveTextContent(TERMS)
  expect(screen.getByRole('link', { name: /conditions de vente/ })).toHaveAttribute(
    'href',
    '/conditions-de-vente',
  )
})

test('a load error is explained, and "Réessayer" reads the offers again', async () => {
  server.answerNextOffers({ status: 503, body: { error: 'payments_unavailable' } })
  open('/offres')

  expect(await screen.findByRole('alert')).toHaveTextContent(LOAD_ERROR)
  expect(queryCard('Starter')).not.toBeInTheDocument()

  fireEvent.click(screen.getByRole('button', { name: 'Réessayer' }))

  expect(await screen.findByRole('region', { name: 'Starter' })).toBeVisible()
  expect(screen.queryByText(LOAD_ERROR)).not.toBeInTheDocument()
  expect(offerRequests).toHaveLength(2)
})

test('a network failure of the load is explained the same way', async () => {
  server.answerNextOffers('offline')
  open('/offres')

  expect(await screen.findByRole('alert')).toHaveTextContent(LOAD_ERROR)
  expect(screen.getByRole('button', { name: 'Réessayer' })).toBeVisible()
})

test('an answer without valid offers is a load error', async () => {
  server.answerNextOffers({ status: 200, body: { offers: [{ id: 'discovery' }] } })
  open('/offres')

  expect(await screen.findByRole('alert')).toHaveTextContent(LOAD_ERROR)
})

test('a cancelled payment is announced, with the offers and a way back to the vehicle', async () => {
  await openOffers('/offres?paiement=annule')

  expect(screen.getByText(CANCELLED)).toHaveAttribute('role', 'status')
  expect(card('Pack Découverte')).toBeVisible()
  expect(screen.getByRole('link', { name: 'Retour à mon véhicule' })).toHaveAttribute(
    'href',
    '/vehicules/nouveau?etape=details',
  )
})

test('without a cancelled payment, no such notice nor link', async () => {
  await openOffers()

  expect(screen.queryByText(CANCELLED)).not.toBeInTheDocument()
  expect(screen.queryByRole('link', { name: 'Retour à mon véhicule' })).not.toBeInTheDocument()
})

test('"Choisir le Pack Découverte" opens the Checkout of the server', async () => {
  await openOffers()

  fireEvent.click(choose())

  await waitFor(() => {
    expect(assign).toHaveBeenCalledWith(CHECKOUT_URL)
  })
  expect(checkoutRequests).toEqual([{ owner: 'fictitious-user', body: { offer: 'discovery' } }])
  expect(reportError).not.toHaveBeenCalled()
})

test('a Checkout URL of the app itself is opened too', async () => {
  const url = `${window.location.origin}/paiement?session_id=cs_test_fictitious`
  server.answerCheckout({ status: 200, body: { url, reused: false } })
  await openOffers()

  fireEvent.click(choose())

  await waitFor(() => {
    expect(assign).toHaveBeenCalledWith(url)
  })
})

test('the button is busy while the Checkout opens, and a second press sends nothing', async () => {
  server.answerCheckout('pending')
  await openOffers()

  fireEvent.click(choose())

  await waitFor(() => {
    expect(choose()).toHaveAttribute('aria-busy', 'true')
  })
  expect(choose()).toBeDisabled()
  fireEvent.click(choose())
  expect(checkoutRequests).toHaveLength(1)
})

test.each([
  'https://evil.example.test/pay',
  'https://checkout.stripe.com.evil.example.test/pay',
  'http://checkout.stripe.com/pay',
  'javascript:alert(1)',
])('a foreign URL %s is refused with the generic error', async (url) => {
  server.answerCheckout({ status: 200, body: { url, reused: false } })
  await openOffers()

  fireEvent.click(choose())

  expect(await screen.findByRole('alert')).toHaveTextContent(UNEXPECTED)
  expect(assign).not.toHaveBeenCalled()
  expect(String(vi.mocked(reportError).mock.lastCall?.[0])).not.toContain(url)
  expect(choose()).toBeEnabled()
})

const CHECKOUT_ERRORS = [
  [409, 'checkout_busy', 'Un paiement est déjà en cours. Réessayez dans un instant.'],
  [429, 'rate_limited', 'Trop de tentatives. Réessayez dans une heure.'],
  [503, 'payments_unavailable', 'Le paiement est momentanément indisponible. Réessayez plus tard.'],
  [403, 'unverified', 'Confirmez votre adresse email pour acheter un pack.'],
] as const

test.each(CHECKOUT_ERRORS)('a refusal %i %s is explained', async (status, code, message) => {
  server.answerCheckout({ status, body: { error: code } })
  await openOffers()

  fireEvent.click(choose())

  expect(await screen.findByRole('alert')).toHaveTextContent(message)
  expect(assign).not.toHaveBeenCalled()
  expect(choose()).toBeEnabled()
  expect(reportError).not.toHaveBeenCalled()
})

test('a Discovery Pack already bought is explained, and the offers are read again', async () => {
  server.answerCheckout({ status: 409, body: { error: 'already_bought' } })
  await openOffers()
  server.answerOffers(offerList({ discovery: { available: false } }))

  fireEvent.click(choose())

  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Vous avez déjà acheté le Pack Découverte.',
  )
  await waitFor(() => {
    expect(queryCard('Pack Découverte')).not.toBeInTheDocument()
  })
  expect(screen.getByRole('alert')).toHaveTextContent('Vous avez déjà acheté le Pack Découverte.')
  expect(offerRequests).toHaveLength(2)
  expect(assign).not.toHaveBeenCalled()
  expect(reportError).not.toHaveBeenCalled()
})

test('a network failure of the Checkout is explained', async () => {
  server.answerCheckout('offline')
  await openOffers()

  fireEvent.click(choose())

  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Connexion impossible. Vérifiez votre réseau puis réessayez.',
  )
  expect(reportError).not.toHaveBeenCalled()
})

test('an unexpected refusal is reported with its status and code only', async () => {
  server.answerCheckout({
    status: 403,
    body: { error: 'origin_not_allowed', detail: 'cs_test_secret' },
  })
  await openOffers()

  fireEvent.click(choose())

  expect(await screen.findByRole('alert')).toHaveTextContent(UNEXPECTED)
  expect(reportError).toHaveBeenCalledWith(
    new Error('Unexpected answer: checkout 403 origin_not_allowed'),
  )
})

test('a new press clears the previous error', async () => {
  server.answerCheckout({ status: 429, body: { error: 'rate_limited' } })
  await openOffers()
  fireEvent.click(choose())
  await screen.findByRole('alert')
  server.answerCheckout('pending')

  fireEvent.click(choose())

  await waitFor(() => {
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})

test('a load error reports only its status and code', async () => {
  server.answerNextOffers({ status: 500, body: { error: 'unexpected', amount: 1234 } })
  open('/offres')

  await screen.findByRole('alert')
  expect(reportError).toHaveBeenCalledWith(new Error('Unreadable offers: 500 unexpected'))
})

const OPEN_PLANS = offerList({ starter: { available: true }, pro: { available: true } })
const SUBSCRIBED = 'Abonnement en cours'

test('available plans can be chosen, and open the Checkout of their plan', async () => {
  server.answerOffers(OPEN_PLANS)
  await openOffers()

  for (const name of ['Starter', 'Pro']) {
    expect(within(card(name)).getByRole('button')).toBeEnabled()
    expect(card(name)).not.toHaveTextContent(SUBSCRIBED)
  }
  fireEvent.click(within(card('Pro')).getByRole('button'))

  await waitFor(() => {
    expect(assign).toHaveBeenCalledWith(CHECKOUT_URL)
  })
  expect(checkoutRequests).toEqual([{ owner: 'fictitious-user', body: { offer: 'pro' } }])
})

test('nothing on the page mentions a priority', async () => {
  server.answerOffers(OPEN_PLANS)
  await openOffers()

  expect(screen.getByRole('main')).not.toHaveTextContent(/priorit/i)
})

test.each(['active', 'past_due', 'incomplete'])(
  'with a %s subscription, the plans are disabled and say a subscription is running',
  async (status) => {
    server.answerOffers(OPEN_PLANS)
    server.answerSubscriptions(subscriptionRows({ status }))
    await openOffers()

    for (const name of ['Starter', 'Pro']) {
      const button = within(card(name)).getByRole('button')
      expect(button).toBeDisabled()
      expect(card(name)).toHaveTextContent(SUBSCRIBED)
    }
    expect(choose()).toBeEnabled()
    expect(subscriptionRequests).toHaveLength(1)
  },
)

test('with an ended subscription only, the plans can be chosen', async () => {
  server.answerOffers(OPEN_PLANS)
  server.answerSubscriptions(subscriptionRows({ status: 'canceled' }))
  await openOffers()

  expect(within(card('Starter')).getByRole('button')).toBeEnabled()
})

test('a subscription already running is explained, and the plans are read again', async () => {
  server.answerOffers(OPEN_PLANS)
  server.answerCheckout({ status: 409, body: { error: 'already_subscribed' } })
  await openOffers()
  server.answerSubscriptions(subscriptionRows({}))

  fireEvent.click(within(card('Starter')).getByRole('button'))

  expect(await screen.findByRole('alert')).toHaveTextContent('Vous avez déjà un abonnement.')
  await waitFor(() => {
    expect(card('Starter')).toHaveTextContent(SUBSCRIBED)
  })
  expect(within(card('Pro')).getByRole('button')).toBeDisabled()
  expect(assign).not.toHaveBeenCalled()
  expect(reportError).not.toHaveBeenCalled()
})
