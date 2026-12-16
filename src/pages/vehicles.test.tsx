import { fireEvent, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { reportError } from '@/lib/monitoring'
import {
  creditRequests,
  credits,
  listRow,
  LOGO_PATH,
  logoRequests,
  openSession,
  outputBatchSigns,
  profile,
  profileRequests,
  signRequests,
  startAuthServer,
  subscriptionRows,
  vehicleList,
  vehicleReads,
} from '@/test/auth-server'
import { findTitle, open } from '@/test/open'

vi.mock(import('@/lib/monitoring'), async (original) => ({
  ...(await original()),
  reportError: vi.fn(),
}))

const REFUSED_LOGO = 'Choisissez une image PNG ou JPG de 2 Mo au maximum.'
const NETWORK = 'Connexion impossible. Vérifiez votre réseau, puis réessayez.'
const UNEXPECTED = 'Une erreur est survenue. Réessayez.'
const MAX_BYTES = 2_097_152

let server: ReturnType<typeof startAuthServer>

beforeEach(() => {
  server = startAuthServer()
  server.answerVehicle(vehicleList())
  openSession()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.mocked(reportError).mockClear()
})

const nameField = () => screen.getByLabelText('Nom du garage')
const phoneField = () => screen.getByLabelText('Téléphone')
const fileInput = () => screen.getByLabelText<HTMLInputElement>('Choisir le logo du garage')
const saveButton = () => screen.getByRole('button', { name: 'Enregistrer' })
const logo = () => screen.queryByRole('img', { name: 'Logo du garage' })
const saves = () => profileRequests.filter(({ method }) => method === 'PATCH')
const reads = () => profileRequests.filter(({ method }) => method === 'GET')

/** Opens the page, and waits for the form of the profile. */
async function openProfile() {
  open('/vehicules')
  await findTitle('Mes véhicules')
  return screen.findByLabelText('Nom du garage')
}

function fill(name: string, phone: string) {
  fireEvent.change(nameField(), { target: { value: name } })
  fireEvent.change(phoneField(), { target: { value: phone } })
}

const png = (size = 100, type = 'image/png') =>
  new File([new Uint8Array(size)], 'mon logo.png', { type })

function choose(file: File) {
  fireEvent.change(fileInput(), { target: { files: [file] } })
}

const lastReport = () => String(vi.mocked(reportError).mock.lastCall?.[0])

test('the page shows the balance, the vehicles, the profile, the subscription, then the sign-out', async () => {
  await openProfile()

  const order = [
    screen.getByRole('heading', { level: 1, name: 'Mes véhicules' }),
    screen.getByRole('heading', { level: 2, name: 'Packs restants' }),
    screen.getByRole('heading', { level: 2, name: 'Vos véhicules' }),
    screen.getByRole('heading', { level: 2, name: 'Profil garage' }),
    screen.getByRole('button', { name: 'Ajouter mon logo' }),
    nameField(),
    phoneField(),
    saveButton(),
    screen.getByRole('heading', { level: 2, name: 'Abonnement' }),
    screen.getByRole('button', { name: 'Se déconnecter' }),
  ]
  for (const [index, element] of order.slice(1).entries()) {
    expect(order[index]?.compareDocumentPosition(element)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  }
  expect(screen.queryByText('Bientôt disponible.')).not.toBeInTheDocument()
})

test('opened directly, the page says nothing about a deleted vehicle', async () => {
  await openProfile()

  expect(screen.queryByText('Véhicule supprimé.')).not.toBeInTheDocument()
})

test('while the profile is read, no field shows', async () => {
  server.answerReads(profile({ garageName: 'Garage Test' }), 'pending')
  open('/vehicules')
  await findTitle('Mes véhicules')
  await vi.waitFor(() => expect(reads()).toHaveLength(2))

  expect(screen.getByRole('heading', { level: 2, name: 'Profil garage' })).toBeVisible()
  const section = screen.getByRole('region', { name: 'Profil garage' })
  expect(within(section).getByText('Chargement…')).toBeInTheDocument()
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Enregistrer' })).not.toBeInTheDocument()
})

test('without a logo, the fields hold the stored profile and the square says "Logo"', async () => {
  server.setProfile({ garageName: 'Garage Test', phone: '06 12 34 56 78' })
  await openProfile()

  expect(nameField()).toHaveValue('Garage Test')
  expect(phoneField()).toHaveValue('06 12 34 56 78')
  expect(phoneField()).toHaveAttribute('type', 'tel')
  expect(phoneField()).toHaveAttribute('autocomplete', 'tel')
  expect(screen.getByText('Logo')).toBeVisible()
  expect(logo()).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Ajouter mon logo' })).toBeEnabled()
  expect(fileInput()).toHaveAttribute('accept', 'image/png,image/jpeg')
  expect(signRequests).toEqual([])
  expect(reads()[1]?.query.get('select')?.split(',')).toEqual(
    expect.arrayContaining(['garage_name', 'phone', 'logo_path']),
  )
})

test('an empty phone shows an empty field', async () => {
  await openProfile()

  expect(phoneField()).toHaveValue('')
})

test('with a logo, it shows through a signed URL of 60 seconds', async () => {
  server.setProfile({ garageName: 'Garage Test', logoPath: LOGO_PATH })
  await openProfile()

  expect(await screen.findByRole('img', { name: 'Logo du garage' })).toHaveAttribute(
    'src',
    expect.stringContaining('token=token-1'),
  )
  expect(signRequests).toEqual([{ path: LOGO_PATH, expiresIn: 60 }])
  expect(screen.getByRole('button', { name: 'Remplacer mon logo' })).toBeEnabled()
  expect(screen.queryByText('Logo')).not.toBeInTheDocument()
})

test('an unreadable profile can be read again', async () => {
  server.answerReads(profile({ garageName: 'Garage Test' }), 'offline')
  open('/vehicules')

  expect(await screen.findByRole('alert')).toHaveTextContent('Impossible d’afficher votre profil.')
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument()

  server.setProfile({ garageName: 'Garage du Port', phone: '01 23 45 67 89' })
  fireEvent.click(screen.getByRole('button', { name: 'Réessayer' }))
  expect(await screen.findByLabelText('Nom du garage')).toHaveValue('Garage du Port')
  expect(phoneField()).toHaveValue('01 23 45 67 89')
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

test.each([
  ['', '06 12 34 56 78', 'name', 'Indiquez le nom de votre garage.'],
  ['a'.repeat(81), '', 'name', '80 caractères au maximum.'],
  ['Garage Test', '06 12 34 56', 'phone', 'Saisissez un numéro de téléphone français valide.'],
  ['Garage Test', '+44 7911 123456', 'phone', 'Saisissez un numéro de téléphone français valide.'],
  ['  ', 'abc', 'name', 'Indiquez le nom de votre garage.'],
])('"%s" and "%s" are refused before any request', async (name, phone, invalid, message) => {
  await openProfile()
  fill(name, phone)
  fireEvent.click(saveButton())

  const field = invalid === 'name' ? nameField() : phoneField()
  expect(field).toBeInvalid()
  expect(field).toHaveFocus()
  expect(field).toHaveAccessibleDescription(message)
  expect(saves()).toEqual([])
})

test('both invalid fields show their message, and the focus goes to the name', async () => {
  await openProfile()
  fill('', '12')
  fireEvent.click(saveButton())

  expect(nameField()).toHaveFocus()
  expect(nameField()).toBeInvalid()
  expect(phoneField()).toBeInvalid()
  expect(phoneField()).toHaveAccessibleDescription(
    'Saisissez un numéro de téléphone français valide.',
  )
})

test('the profile is saved, with the phone as the database stores it', async () => {
  await openProfile()
  fill('  Garage du Port ', '+33 6 12 34 56 78')
  fireEvent.click(saveButton())

  expect(await screen.findByText('Profil enregistré.')).toHaveAttribute('role', 'status')
  expect(saves()).toMatchObject([
    { body: { garage_name: 'Garage du Port', phone: '06 12 34 56 78' } },
  ])
  expect(saves()[0]?.query.get('user_id')).toBe('eq.fictitious-user')
  expect(phoneField()).toHaveValue('06 12 34 56 78')
  expect(nameField()).toHaveValue('Garage du Port')

  fireEvent.change(nameField(), { target: { value: 'Garage du Port 2' } })
  expect(screen.queryByText('Profil enregistré.')).not.toBeInTheDocument()
})

test('an empty phone is saved as none', async () => {
  server.setProfile({ garageName: 'Garage Test', phone: '06 12 34 56 78' })
  await openProfile()
  fill('Garage Test', '  ')
  fireEvent.click(saveButton())

  expect(await screen.findByText('Profil enregistré.')).toBeVisible()
  expect(saves()).toMatchObject([{ body: { garage_name: 'Garage Test', phone: null } }])
})

test.each([
  ['offline' as const, NETWORK, 0],
  [
    { status: 500, body: { code: 'XX000', message: 'Garage du Port 06 12 34 56 78' } },
    UNEXPECTED,
    1,
  ],
  [{ status: 200, body: [] }, UNEXPECTED, 1],
])('the failure %j keeps the fields', async (answer, message, reports) => {
  await openProfile()
  server.setGarage({ answer })
  fill('Garage du Port', '0612345678')
  fireEvent.click(saveButton())

  expect(await screen.findByRole('alert')).toHaveTextContent(message)
  expect(nameField()).toHaveValue('Garage du Port')
  expect(phoneField()).toHaveValue('0612345678')
  expect(saveButton()).toBeEnabled()
  expect(screen.queryByText('Profil enregistré.')).not.toBeInTheDocument()
  expect(reportError).toHaveBeenCalledTimes(reports)
})

test('the error report holds neither the name nor the phone', async () => {
  await openProfile()
  server.setGarage({
    answer: { status: 500, body: { code: 'XX000', message: 'Garage du Port 06 12 34 56 78' } },
  })
  fill('Garage du Port', '06 12 34 56 78')
  fireEvent.click(saveButton())
  await screen.findByRole('alert')

  expect(reportError).toHaveBeenCalledTimes(1)
  expect(lastReport()).toContain('500')
  expect(lastReport()).not.toContain('Garage du Port')
  expect(lastReport()).not.toMatch(/06 ?12/)
})

test('a double tap saves once, and the button says what happens', async () => {
  await openProfile()
  server.setGarage({ answer: 'pending' })
  fill('Garage du Port', '')
  fireEvent.click(saveButton())

  expect(await screen.findByRole('button', { name: 'Enregistrement en cours…' })).toBeDisabled()
  fireEvent.submit(nameField())
  await vi.waitFor(() => expect(saves()).toHaveLength(1))
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(saves()).toHaveLength(1)
})

test('the logo button opens the file input', async () => {
  await openProfile()
  const click = vi.spyOn(fileInput(), 'click')
  fireEvent.click(screen.getByRole('button', { name: 'Ajouter mon logo' }))

  expect(click).toHaveBeenCalledTimes(1)
})

test('a chosen logo is sent at once, and the button says what happens', async () => {
  await openProfile()
  server.answerLogo('pending')
  choose(png(1234))

  expect(await screen.findByRole('button', { name: 'Envoi en cours…' })).toBeDisabled()
  expect(logoRequests).toEqual([{ type: 'image/png', size: 1234, owner: 'fictitious-user' }])
  expect(saves()).toEqual([])
})

test('a sent logo shows, and can be replaced', async () => {
  await openProfile()
  choose(png())

  expect(await screen.findByRole('img', { name: 'Logo du garage' })).toHaveAttribute(
    'src',
    expect.stringContaining('token=token-1'),
  )
  expect(signRequests).toEqual([{ path: LOGO_PATH, expiresIn: 60 }])
  const replace = screen.getByRole('button', { name: 'Remplacer mon logo' })
  expect(replace).toBeEnabled()

  choose(png(200, 'image/jpeg'))
  await vi.waitFor(() => {
    expect(logo()).toHaveAttribute('src', expect.stringContaining('token=token-2'))
  })
  expect(logoRequests).toEqual([
    { type: 'image/png', size: 100, owner: 'fictitious-user' },
    { type: 'image/jpeg', size: 200, owner: 'fictitious-user' },
  ])
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

test.each([
  ['a GIF', png(100, 'image/gif')],
  ['a file without type', png(100, '')],
  ['a file over 2 MB', png(MAX_BYTES + 1)],
])('%s is refused without any request, and the logo stays', async (_case, file) => {
  server.setProfile({ garageName: 'Garage Test', logoPath: LOGO_PATH })
  await openProfile()
  await screen.findByRole('img', { name: 'Logo du garage' })
  choose(file)

  expect(await screen.findByRole('alert')).toHaveTextContent(REFUSED_LOGO)
  expect(logoRequests).toEqual([])
  expect(logo()).toHaveAttribute('src', expect.stringContaining('token=token-1'))
})

test('a file of 2 MB exactly is sent', async () => {
  await openProfile()
  choose(png(MAX_BYTES))

  expect(await screen.findByRole('img', { name: 'Logo du garage' })).toBeVisible()
  expect(logoRequests).toHaveLength(1)
})

test.each([
  ['the real type', 415, 'unsupported_type'],
  ['the size', 413, 'too_large'],
])('the server refuses %s, and the logo stays', async (_case, status, error) => {
  server.setProfile({ garageName: 'Garage Test', logoPath: LOGO_PATH })
  await openProfile()
  await screen.findByRole('img', { name: 'Logo du garage' })
  server.answerLogo({ status, body: { error } })
  choose(png())

  expect(await screen.findByRole('alert')).toHaveTextContent(REFUSED_LOGO)
  expect(logoRequests).toHaveLength(1)
  expect(logo()).toHaveAttribute('src', expect.stringContaining('token=token-1'))
  expect(screen.getByRole('button', { name: 'Remplacer mon logo' })).toBeEnabled()
  expect(reportError).not.toHaveBeenCalled()
})

test.each([
  ['offline' as const, NETWORK, 0],
  [{ status: 401, body: { error: 'unauthorized' } }, UNEXPECTED, 1],
  [{ status: 500, body: { error: 'unexpected' } }, UNEXPECTED, 1],
])('the upload failure %j keeps the logo', async (answer, message, reports) => {
  server.setProfile({ garageName: 'Garage Test', logoPath: LOGO_PATH })
  await openProfile()
  await screen.findByRole('img', { name: 'Logo du garage' })
  server.answerLogo(answer)
  choose(png())

  expect(await screen.findByRole('alert')).toHaveTextContent(message)
  expect(logo()).toHaveAttribute('src', expect.stringContaining('token=token-1'))
  expect(screen.getByRole('button', { name: 'Remplacer mon logo' })).toBeEnabled()
  expect(reportError).toHaveBeenCalledTimes(reports)
  expect(lastReport()).not.toContain('mon logo')
  expect(lastReport()).not.toContain(LOGO_PATH)
})

test.each([
  ['offline' as const],
  [{ status: 400, body: { statusCode: '404', error: 'not_found', message: 'Object not found' } }],
])('without a signed URL (%j), the square says "Logo", without alert', async (answer) => {
  server.setProfile({ garageName: 'Garage Test', logoPath: LOGO_PATH })
  server.answerSign(answer)
  await openProfile()
  await vi.waitFor(() => expect(signRequests).toHaveLength(1))

  expect(await screen.findByText('Logo')).toBeVisible()
  expect(logo()).not.toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Remplacer mon logo' })).toBeEnabled()
})

test('a logo that does not load leaves the square "Logo", without alert', async () => {
  server.setProfile({ garageName: 'Garage Test', logoPath: LOGO_PATH })
  await openProfile()
  fireEvent.error(await screen.findByRole('img', { name: 'Logo du garage' }))

  expect(await screen.findByText('Logo')).toBeVisible()
  expect(logo()).not.toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

const balanceCard = () => screen.getByRole('region', { name: 'Packs restants' })
const vehicleSection = () => screen.getByRole('region', { name: 'Vos véhicules' })
const rows = () => within(vehicleSection()).queryAllByRole('listitem')
const showMore = () => within(vehicleSection()).queryByRole('button', { name: 'Afficher plus' })
const moreButton = () => within(vehicleSection()).getByRole('button', { name: 'Afficher plus' })
const thumbnail = (row: HTMLElement) => within(row).queryByRole('presentation')
const reports = () => vi.mocked(reportError).mock.calls.map(([error]) => String(error))
const failure = { status: 500, body: { code: 'XX000', message: 'Véhicule 1 fictitious-user' } }

/** The item at this position, which the test needs. */
function at<T>(items: T[], index: number): T {
  const item = items[index]
  if (item === undefined) throw new Error(`nothing at ${String(index)}`)
  return item
}

/** `count` completed rows, each one second older than the previous one. */
const page = (count: number, from = 1) =>
  Array.from({ length: count }, (_, index) =>
    listRow(from + index, {
      created_at: new Date(Date.UTC(2026, 11, 16, 10, 0, 60 - from - index)).toISOString(),
    }),
  )

async function openList() {
  open('/vehicules')
  await findTitle('Mes véhicules')
  await vi.waitFor(() => expect(vehicleReads).toHaveLength(1))
}

test('the balance shows with the badge "Essai gratuit"', async () => {
  await openList()

  expect(await within(balanceCard()).findByText('1')).toBeVisible()
  expect(within(balanceCard()).getByText('Essai gratuit')).toBeVisible()
  expect(creditRequests[0]?.get('select')).toBe('balance,trial,subscription,purchase')
  expect(screen.queryByText(/Offre Découverte/)).not.toBeInTheDocument()
})

test('without a balance row, the balance is 0 with the badge "Essai gratuit"', async () => {
  server.answerCredits(credits())
  await openList()

  expect(await within(balanceCard()).findByText('0')).toBeVisible()
  expect(within(balanceCard()).getByText('Essai gratuit')).toBeVisible()
})

test.each([{ purchase: 3 }, { subscription: 3 }])(
  'a paid balance %j has no badge',
  async (paid) => {
    server.answerCredits(credits(paid))
    await openList()

    expect(await within(balanceCard()).findByText('3')).toBeVisible()
    expect(within(balanceCard()).queryByText('Essai gratuit')).not.toBeInTheDocument()
  },
)

test.each(['active', 'past_due'])(
  'with a %s subscription, a balance of trial credits only has no badge',
  async (status) => {
    server.answerCredits(credits({ trial: 1 }))
    server.answerSubscriptions(subscriptionRows({ status }))
    await openList()

    expect(await within(balanceCard()).findByText('1')).toBeVisible()
    expect(within(balanceCard()).queryByText('Essai gratuit')).not.toBeInTheDocument()
  },
)

test('with an ended subscription only, the badge "Essai gratuit" stays', async () => {
  server.answerSubscriptions(subscriptionRows({ status: 'canceled' }))
  await openList()

  expect(await within(balanceCard()).findByText('Essai gratuit')).toBeVisible()
})

test('while the balance is read, it shows a dash and says it loads', async () => {
  server.answerCredits('pending')
  await openList()

  expect(within(balanceCard()).getByText('—')).toHaveAttribute('aria-hidden', 'true')
  expect(within(balanceCard()).getByRole('status')).toHaveTextContent('Chargement…')
  expect(within(balanceCard()).queryByText('Essai gratuit')).not.toBeInTheDocument()
})

test('an unreadable balance can be read again', async () => {
  server.answerCredits(failure)
  await openList()

  expect(await within(balanceCard()).findByRole('alert')).toHaveTextContent('Solde indisponible.')
  server.answerCredits(credits({ trial: 1 }))
  fireEvent.click(within(balanceCard()).getByRole('button', { name: 'Réessayer' }))

  expect(await within(balanceCard()).findByText('1')).toBeVisible()
  expect(within(balanceCard()).queryByRole('alert')).not.toBeInTheDocument()
})

test('without a subscription, the subscription card offers the plans, and no offer of the image', async () => {
  await openList()

  const card = screen.getByRole('region', { name: 'Abonnement' })
  expect(await within(card).findByText('Aucun abonnement.')).toBeVisible()
  expect(within(card).queryByRole('button')).not.toBeInTheDocument()
  expect(screen.queryByText(/10 packs offerts/)).not.toBeInTheDocument()
  expect(screen.queryByText(/Offre Découverte/)).not.toBeInTheDocument()
})

test('the vehicles are read newest first, without their specs or listing', async () => {
  server.answerVehicle(vehicleList(...page(3)))
  await openList()

  await vi.waitFor(() => expect(rows()).toHaveLength(3))
  expect(rows().map((row) => within(row).getByText(/^Véhicule \d+$/).textContent)).toEqual([
    'Véhicule 1',
    'Véhicule 2',
    'Véhicule 3',
  ])
  const query = vehicleReads[0]
  expect(query?.get('select')).toBe('id,title,status,created_at,generated_photos,photos_expire_at')
  expect(query?.get('order')).toBe('created_at.desc,id.desc')
  expect(query?.get('limit')).toBe('21')
  expect(query?.has('or')).toBe(false)
  expect(query?.has('user_id')).toBe(false)
})

test('a row shows its title, its day in Paris and its status as text', async () => {
  server.answerVehicle(
    vehicleList(
      listRow(1, { status: 'processing', created_at: '2026-12-15T23:30:00.5+00:00' }),
      listRow(2, { title: null, status: 'failed' }),
      listRow(3),
    ),
  )
  await openList()

  await vi.waitFor(() => expect(rows()).toHaveLength(3))
  const [processing, failed, completed] = rows() as [HTMLElement, HTMLElement, HTMLElement]
  expect(within(processing).getByText('Véhicule 1')).toBeVisible()
  const day = within(processing).getByText('16 décembre 2026')
  expect(day.tagName).toBe('TIME')
  expect(day).toHaveAttribute('datetime', '2026-12-15T23:30:00.5+00:00')
  expect(within(processing).getByText('En cours')).toBeVisible()
  expect(within(failed).getByText('Véhicule sans titre')).toBeVisible()
  expect(within(failed).getByText('Échoué')).toBeVisible()
  expect(within(completed).getByText('Terminé')).toBeVisible()
})

test('only completed rows get a thumbnail, all signed at once for 60 seconds', async () => {
  const three = page(3)
  const [first, second, third] = [at(three, 0), at(three, 1), at(three, 2)]
  server.answerVehicle(
    vehicleList(first, { ...second, status: 'processing' }, { ...third, status: 'failed' }),
  )
  await openList()

  await vi.waitFor(() => expect(rows()).toHaveLength(3))
  const [completed, processing, failed] = rows() as [HTMLElement, HTMLElement, HTMLElement]
  const image = await vi.waitFor(() => {
    const found = thumbnail(completed)
    if (!found) throw new Error('no thumbnail')
    return found
  })
  expect(image).toHaveAttribute('alt', '')
  expect(image).toHaveAttribute('loading', 'lazy')
  expect(image).toHaveAttribute('src', expect.stringContaining('token=list-token'))
  expect(thumbnail(processing)).not.toBeInTheDocument()
  expect(thumbnail(failed)).not.toBeInTheDocument()
  expect(outputBatchSigns).toEqual([{ paths: [first.generated_photos[0]], expiresIn: 60 }])
})

test('a completed row whose photos expired says "Photos expirées", with the placeholder and no signing', async () => {
  const [expired, current] = page(2)
  if (!expired || !current) throw new Error('no rows')
  server.answerVehicle(
    vehicleList(
      { ...expired, photos_expire_at: '2026-01-01T00:00:00+00:00' },
      { ...current, photos_expire_at: '2099-01-01T00:00:00+00:00' },
    ),
  )
  await openList()

  await vi.waitFor(() => expect(rows()).toHaveLength(2))
  const [expiredRow, currentRow] = rows() as [HTMLElement, HTMLElement]
  await vi.waitFor(() => expect(thumbnail(currentRow)).toBeInTheDocument())
  expect(within(expiredRow).getByText('Photos expirées')).toBeVisible()
  expect(within(expiredRow).queryByText('Terminé')).not.toBeInTheDocument()
  expect(thumbnail(expiredRow)).not.toBeInTheDocument()
  expect(expiredRow.querySelector('svg[aria-hidden="true"]')).not.toBeNull()
  expect(within(currentRow).getByText('Terminé')).toBeVisible()
  expect(outputBatchSigns).toEqual([{ paths: [current.generated_photos[0]], expiresIn: 60 }])
})

test.each([['offline' as const], [failure]])(
  'without signed URLs (%j), the rows show the placeholder, without alert or report',
  async (answer) => {
    server.answerVehicle(vehicleList(...page(2)))
    server.answerOutputBatchSign(answer)
    await openList()

    await vi.waitFor(() => expect(outputBatchSigns).toHaveLength(1))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(rows()).toHaveLength(2)
    expect(rows().filter(thumbnail)).toEqual([])
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(reportError).not.toHaveBeenCalled()
  },
)

test('a thumbnail that does not load leaves the placeholder', async () => {
  server.answerVehicle(vehicleList(...page(1)))
  await openList()

  const row = await vi.waitFor(() => {
    const [found] = rows()
    if (!found || !thumbnail(found)) throw new Error('no thumbnail')
    return found
  })
  fireEvent.error(within(row).getByRole('presentation'))

  expect(thumbnail(row)).not.toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

test('without a vehicle, the list invites to process the first one', async () => {
  await openList()

  expect(await within(vehicleSection()).findByText('Aucun véhicule pour l’instant.')).toBeVisible()
  expect(
    within(vehicleSection()).getByRole('link', { name: 'Traitez le premier' }),
  ).toHaveAttribute('href', '/vehicules/nouveau')
  expect(outputBatchSigns).toEqual([])
})

test('while the vehicles are read, the list says it loads, and the rest loads on its own', async () => {
  server.answerNextVehicles('pending')
  await openList()

  expect(within(vehicleSection()).getByRole('status')).toHaveTextContent('Chargement…')
  expect(await within(balanceCard()).findByText('1')).toBeVisible()
  expect(await screen.findByLabelText('Nom du garage')).toBeVisible()
})

test('an unreadable list can be read again from the first page', async () => {
  server.answerNextVehicles(failure)
  server.answerVehicle(vehicleList(...page(2)))
  await openList()

  expect(await within(vehicleSection()).findByRole('alert')).toHaveTextContent(
    'Impossible d’afficher vos véhicules.',
  )
  fireEvent.click(within(vehicleSection()).getByRole('button', { name: 'Réessayer' }))

  await vi.waitFor(() => expect(rows()).toHaveLength(2))
  expect(vehicleReads[1]?.has('or')).toBe(false)
  expect(within(vehicleSection()).queryByRole('alert')).not.toBeInTheDocument()
})

test('exactly 20 vehicles show without "Afficher plus"', async () => {
  server.answerVehicle(vehicleList(...page(20)))
  await openList()

  await vi.waitFor(() => expect(rows()).toHaveLength(20))
  expect(showMore()).not.toBeInTheDocument()
})

test('with 21 vehicles, 20 show, and "Afficher plus" adds the next one and moves the focus to it', async () => {
  const first = page(21)
  server.answerNextVehicles(vehicleList(...first), vehicleList(at(first, 20)))
  await openList()

  await vi.waitFor(() => expect(rows()).toHaveLength(20))
  expect(within(vehicleSection()).queryByText('Véhicule 21')).not.toBeInTheDocument()
  fireEvent.click(moreButton())

  await vi.waitFor(() => expect(rows()).toHaveLength(21))
  expect(rows()[20]).toHaveTextContent('Véhicule 21')
  expect(rows()[20]).toHaveFocus()
  expect(showMore()).not.toBeInTheDocument()
  expect(outputBatchSigns).toHaveLength(2)
})

test('while the next page is read, the button says it loads and is disabled', async () => {
  server.answerNextVehicles(vehicleList(...page(21)), 'pending')
  await openList()

  await vi.waitFor(() => expect(rows()).toHaveLength(20))
  fireEvent.click(moreButton())

  expect(
    await within(vehicleSection()).findByRole('button', { name: 'Chargement…' }),
  ).toBeDisabled()
})

test('the next page starts after the last row shown, without duplicate', async () => {
  const first = page(21)
  const last = at(first, 19)
  // A vehicle created meanwhile is newer: the cursor leaves it out of the next page.
  server.answerNextVehicles(vehicleList(...first), vehicleList(at(first, 20)))
  await openList()

  await vi.waitFor(() => expect(rows()).toHaveLength(20))
  fireEvent.click(moreButton())
  await vi.waitFor(() => expect(rows()).toHaveLength(21))

  expect(vehicleReads[1]?.get('or')).toBe(
    `(created_at.lt."${last.created_at}",and(created_at.eq."${last.created_at}",id.lt.${last.id}))`,
  )
  const titles = rows().map((row) => row.textContent)
  expect(new Set(titles).size).toBe(21)
})

test('an unreadable next page keeps the rows and the button', async () => {
  server.answerNextVehicles(vehicleList(...page(21)), failure)
  await openList()

  await vi.waitFor(() => expect(rows()).toHaveLength(20))
  fireEvent.click(moreButton())

  expect(await within(vehicleSection()).findByRole('alert')).toHaveTextContent(
    'Impossible de charger la suite.',
  )
  expect(rows()).toHaveLength(20)
  expect(showMore()).toBeEnabled()
})

test('a failed read is reported with its status and code only', async () => {
  server.answerNextVehicles(failure)
  server.answerCredits(failure)
  await openList()
  await within(vehicleSection()).findByRole('alert')
  await within(balanceCard()).findByRole('alert')

  expect(reports()).toHaveLength(2)
  for (const report of reports()) {
    expect(report).toContain('500')
    expect(report).toContain('XX000')
    expect(report).not.toContain('Véhicule 1')
    expect(report).not.toContain('fictitious-user')
  }
})

test('an offline read is not reported', async () => {
  server.answerNextVehicles('offline')
  server.answerCredits('offline')
  await openList()
  await within(vehicleSection()).findByRole('alert')
  await within(balanceCard()).findByRole('alert')

  expect(reportError).not.toHaveBeenCalled()
})

test('no report holds a title, an id, a path or a signed URL', async () => {
  const first = at(page(1), 0)
  server.answerNextVehicles(vehicleList(first), failure)
  server.answerOutputBatchSign(failure)
  await openList()
  await vi.waitFor(() => expect(outputBatchSigns).toHaveLength(1))

  for (const report of reports()) {
    expect(report).not.toContain(first.title)
    expect(report).not.toContain(first.id)
    expect(report).not.toContain('list-token')
  }
})
