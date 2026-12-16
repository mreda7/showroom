import { screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import type { Publisher } from '@/legal/publisher'
import { openSession, startAuthServer } from '@/test/auth-server'
import { findTitle, open } from '@/test/open'

const COMPANY: Publisher = {
  name: 'Société Exemple',
  status: { kind: 'company', form: 'SAS', capital: '1 000 €' },
  address: '1 rue de l’Exemple, 75000 Paris',
  registration: 'RCS Paris 000 000 000',
  vatNumber: 'FR00000000000',
  email: 'contact@exemple.test',
  phone: '01 00 00 00 00',
  director: 'Camille Exemple',
  hostPhone: '+1 000 000 0000',
}
const SOLE_TRADER: Publisher = {
  ...COMPANY,
  name: 'Camille Exemple',
  status: { kind: 'sole trader' },
  registration: 'RNE 000 000 000',
  vatNumber: null,
  hostPhone: null,
}

const published = vi.hoisted((): { publisher: unknown } => ({ publisher: null }))
vi.mock('@/legal/publisher', () => ({
  get PUBLISHER() {
    return published.publisher
  },
}))

const DOCUMENTS = [
  ['/conditions', 'Conditions d’utilisation'],
  ['/confidentialite', 'Politique de confidentialité'],
  ['/mentions-legales', 'Mentions légales'],
  ['/conditions-de-vente', 'Conditions de vente'],
] as const
const MISSING = 'Ce document n’est pas encore publié.'
const INVITATION = 'Consultez nos documents avant de créer votre compte :'

let server: ReturnType<typeof startAuthServer>

beforeEach(() => {
  server = startAuthServer()
  published.publisher = null
})

afterEach(() => {
  vi.unstubAllGlobals()
})

test.each(DOCUMENTS)('%s says that it is not published yet, and nothing else', async (...page) => {
  const [address, title] = page
  open(address)

  expect(await findTitle(title)).toBeVisible()
  expect(document.title).toBe(`${title} · ShowroomFlash`)
  expect(screen.getByRole('main')).toHaveTextContent(
    new RegExp(`^ShowroomFlash${title}${MISSING}Retour à l’accueil$`),
  )
  expect(screen.getByRole('link', { name: 'Retour à l’accueil' })).toHaveAttribute('href', '/')
  expect(screen.queryByRole('navigation')).not.toBeInTheDocument()
})

test.each(DOCUMENTS)('%s also opens for a signed-in user', async (address, title) => {
  openSession()
  const router = open(address)

  expect(await findTitle(title)).toBeVisible()
  expect(router.state.location.pathname).toBe(address)
  expect(screen.queryByRole('navigation')).not.toBeInTheDocument()
})

test.each(DOCUMENTS)('%s shows its text and its date once published', async (address, title) => {
  published.publisher = COMPANY
  open(address)

  expect(await findTitle(title)).toBeVisible()
  expect(screen.queryByText(MISSING)).not.toBeInTheDocument()
  expect(screen.getByText(/^Version du \d{1,2}(er)? \p{L}+ \d{4}$/u)).toBeVisible()
  expect(screen.getAllByRole('heading', { level: 2 }).length).toBeGreaterThan(2)
  expect(screen.getByRole('main')).toHaveTextContent(COMPANY.name)
  expect(screen.getByRole('main')).toHaveTextContent(COMPANY.email)
})

test('the privacy notice lists each processor with its location', async () => {
  published.publisher = COMPANY
  open('/confidentialite')
  await findTitle('Politique de confidentialité')

  const list = screen.getByRole('list', { name: 'Sous-traitants' })
  for (const [name, location] of [
    ['Supabase', 'Union européenne'],
    ['Vercel', 'États-Unis'],
    ['Sentry', 'Allemagne'],
    ['Stripe', 'Irlande'],
  ] as const) {
    const item = within(list).getByRole('heading', { name }).closest('li')
    expect(item).toHaveTextContent(location)
  }
})

test('the privacy notice gives the retention of the credits and of the trial claims', async () => {
  published.publisher = COMPANY
  open('/confidentialite')
  await findTitle('Politique de confidentialité')

  const section = screen.getByRole('heading', { name: 'Durée de conservation' }).closest('section')
  if (!section) throw new Error('The retention section is missing')
  const items = within(section)
    .getAllByRole('listitem')
    .map((item) => item.textContent)
  expect(items).toContainEqual(
    expect.stringMatching(/historique des crédits.*sans lien avec (le|votre) compte.*10 ans/i),
  )
  expect(items).toContainEqual(
    expect.stringMatching(/empreinte de (l’|votre )adresse email.*3 ans.*second essai gratuit/i),
  )
})

test('the privacy notice describes the demo without an account', async () => {
  published.publisher = COMPANY
  open('/confidentialite')
  await findTitle('Politique de confidentialité')

  const main = screen.getByRole('main')
  expect(main).toHaveTextContent(/essai.*photo.*OpenAI.*Photoroom/i)
  const section = screen.getByRole('heading', { name: 'Durée de conservation' }).closest('section')
  if (!section) throw new Error('The retention section is missing')
  const items = within(section)
    .getAllByRole('listitem')
    .map((item) => item.textContent)
  expect(items).toContainEqual(expect.stringMatching(/empreinte.*adresse IP.*essai.*24 heures/i))
  expect(items).toContainEqual(expect.stringMatching(/photo.*aperçu.*essai.*24 heures/i))
  const purposes = screen
    .getByRole('heading', { name: 'Pourquoi, et sur quelle base' })
    .closest('section')
  expect(purposes).toHaveTextContent(/un essai gratuit par connexion.*intérêt légitime/i)

  const list = screen.getByRole('list', { name: 'Sous-traitants' })
  for (const name of ['OpenAI', 'Photoroom']) {
    const item = within(list).getByRole('heading', { name }).closest('li')
    expect(item).toHaveTextContent(/photo de l’essai/i)
  }
})

test('the legal notice identifies a company', async () => {
  published.publisher = COMPANY
  open('/mentions-legales')
  await findTitle('Mentions légales')

  const main = screen.getByRole('main')
  for (const fact of [
    'Société Exemple',
    'SAS au capital de 1 000 €',
    COMPANY.address,
    COMPANY.registration,
    'FR00000000000',
    COMPANY.phone,
    COMPANY.director,
    'Vercel Inc.',
    '+1 000 000 0000',
  ]) {
    expect(main).toHaveTextContent(fact)
  }
})

test('the legal notice identifies a sole trader, without the facts that do not apply', async () => {
  published.publisher = SOLE_TRADER
  open('/mentions-legales')
  await findTitle('Mentions légales')

  const main = screen.getByRole('main')
  expect(main).toHaveTextContent('Camille Exemple, entrepreneur individuel (EI)')
  expect(main).not.toHaveTextContent('capital')
  expect(main).not.toHaveTextContent('TVA')
  expect(main).not.toHaveTextContent('null')
})

const legalLinks = () =>
  DOCUMENTS.map(([, title]) => screen.queryByRole('link', { name: new RegExp(`^${title}`) }))

function expectNewTabs() {
  expect(screen.getByText(INVITATION)).toBeVisible()
  for (const [address, title] of DOCUMENTS) {
    const link = screen.getByRole('link', { name: `${title} (nouvel onglet)` })
    expect(link).toHaveAttribute('href', address)
    expect(link).toHaveAttribute('target', '_blank')
  }
}

test('the sign-up links the documents, in a new tab', async () => {
  open('/inscription')
  await findTitle('Créer mon garage')
  expectNewTabs()
})

test('the login links the documents when Google may create an account', async () => {
  server.offerGoogle()
  open('/connexion')
  await screen.findByRole('button', { name: 'Continuer avec Google' })
  expectNewTabs()
})

test('the login without Google has no such links', async () => {
  open('/connexion')
  await findTitle('Connexion')
  expect(screen.queryByText(INVITATION)).not.toBeInTheDocument()
  expect(legalLinks()).toEqual(DOCUMENTS.map(() => null))
})

test('the welcome page links the documents', async () => {
  open('/')
  await findTitle('Du parking au showroom en 2 minutes.')
  expect(legalLinks().map((link) => link?.getAttribute('href'))).toEqual(
    DOCUMENTS.map(([address]) => address),
  )
})

test.each(DOCUMENTS)('%s links the other documents once published', async (address, title) => {
  published.publisher = COMPANY
  open(address)
  await findTitle(title)

  for (const [other, name] of DOCUMENTS.filter(([path]) => path !== address)) {
    expect(screen.getByRole('link', { name })).toHaveAttribute('href', other)
  }
})

const textOf = (heading: RegExp) => {
  const section = screen.getByRole('heading', { name: heading }).closest('section')
  if (!section) throw new Error(`The section ${String(heading)} is missing`)
  return section.textContent
}

test('the terms of sale give each condition of the offers', async () => {
  published.publisher = COMPANY
  open('/conditions-de-vente')
  await findTitle('Conditions de vente')

  expect(textOf(/offres/i)).toMatch(/prix.*affiché avant le paiement/i)
  expect(textOf(/prix/i)).toMatch(/hors taxes.*toutes taxes comprises/i)
  expect(textOf(/paiement/i)).toMatch(/Stripe.*factures?.*Stripe/is)
  expect(textOf(/packs/i)).toMatch(/n’expirent? jamais/i)
  expect(textOf(/packs/i)).toMatch(/6 photos/)
  expect(textOf(/livraison/i)).toMatch(/immédiate/i)
  expect(textOf(/livraison/i)).toMatch(/pas de droit de rétractation/i)
  const commercial = textOf(/professionnels/i)
  for (const article of ['L441-1', 'L441-10']) {
    expect(commercial).toMatch(
      new RegExp(`article ${article}\\b.*\\(source :.*vérifié le .*\\d{4}\\)`, 'i'),
    )
  }
  expect(textOf(/responsabilité/i)).toMatch(/dommages directs.*faute lourde/is)
  expect(textOf(/droit applicable/i)).toMatch(/droit français/i)
})

test('the terms of sale say a subscription renews each month and ends with its period', async () => {
  published.publisher = COMPANY
  open('/conditions-de-vente')
  await findTitle('Conditions de vente')

  const subscriptions = textOf(/abonnements/i)
  expect(subscriptions).toMatch(/renouvel\S* chaque mois/i)
  expect(subscriptions).toMatch(/résili.*fin de la période/is)
  // The number of the heading aside, no amount and no count of packs.
  expect(subscriptions.replace(/^\d+\./, '')).not.toMatch(/€|\d/)
})

test('the terms of sale show no price: only the legal recovery indemnity is an amount', async () => {
  published.publisher = COMPANY
  open('/conditions-de-vente')
  await findTitle('Conditions de vente')

  const amounts = screen.getByRole('main').textContent.match(/\d[\d\s.,]*\s?€/g)
  expect(amounts).toEqual(['40 €'])
})

test('the privacy notice gives the billing data that Stripe collects, and their retention', async () => {
  published.publisher = COMPANY
  open('/confidentialite')
  await findTitle('Politique de confidentialité')

  const data = textOf(/^Données utilisées$/)
  expect(data).toMatch(/facturation.*raison sociale.*adresse.*numéro de TVA.*email.*Stripe/i)
  expect(textOf(/^Pourquoi/)).toMatch(/facturation.*obligation légale/i)
  expect(textOf(/^Durée de conservation$/)).toMatch(
    /facturation.*10 ans.*article L123-22 du code de commerce/i,
  )
})

test('the privacy notice gives the origin of the sign-up, without any tracker', async () => {
  published.publisher = COMPANY
  open('/confidentialite')
  await findTitle('Politique de confidentialité')

  expect(textOf(/^Données utilisées$/)).toContain(
    'Origine de votre inscription : la source, le support et la campagne indiqués dans l’adresse qui vous a amené (paramètres utm), enregistrés avec le compte.',
  )
  expect(textOf(/^Pourquoi/)).toContain(
    'Mesurer quelles campagnes amènent des inscriptions, sans traceur publicitaire : intérêt légitime.',
  )
  expect(textOf(/^Durée de conservation$/)).toContain('Origine de l’inscription : avec le compte.')
  expect(textOf(/^Stockage sur votre appareil$/)).toMatch(
    /ni cookie publicitaire, ni mesure d’audience.*campagnes.*paramètres de l’adresse.*rien.*appareil/i,
  )
})

test('the privacy notice gives the steps of use, and how long they are kept', async () => {
  published.publisher = COMPANY
  open('/confidentialite')
  await findTitle('Politique de confidentialité')

  expect(textOf(/^Données utilisées$/)).toContain(
    'Étapes de votre utilisation : essai, inscription, premier pack gratuit, début de paiement et paiement, avec leur date.',
  )
  expect(textOf(/^Durée de conservation$/)).toContain(
    'Étapes d’utilisation : 13 mois ; le lien avec le compte disparaît avec lui.',
  )
})
