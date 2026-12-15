import { fireEvent, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { reportError } from '@/lib/monitoring'
import {
  LOGO_PATH,
  logoRequests,
  openSession,
  profile,
  profileRequests,
  signRequests,
  startAuthServer,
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

test('the profile shows after the vehicles and before "Se déconnecter"', async () => {
  await openProfile()

  const main = screen.getByRole('main')
  const order = [
    screen.getByRole('heading', { level: 1, name: 'Mes véhicules' }),
    within(main).getByText('Bientôt disponible.'),
    screen.getByRole('heading', { level: 2, name: 'Profil garage' }),
    screen.getByRole('button', { name: 'Ajouter mon logo' }),
    nameField(),
    phoneField(),
    saveButton(),
    screen.getByRole('button', { name: 'Se déconnecter' }),
  ]
  for (const [index, element] of order.slice(1).entries()) {
    expect(order[index]?.compareDocumentPosition(element)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  }
})

test('while the profile is read, no field shows', async () => {
  server.answerReads(profile({ garageName: 'Garage Test' }), 'pending')
  open('/vehicules')
  await findTitle('Mes véhicules')
  await vi.waitFor(() => expect(reads()).toHaveLength(2))

  expect(screen.getByRole('heading', { level: 2, name: 'Profil garage' })).toBeVisible()
  expect(screen.getByText('Chargement…')).toBeInTheDocument()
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
