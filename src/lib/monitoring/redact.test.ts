import type { RouteObject } from 'react-router'
import { expect, test } from 'vitest'

import { redactPath, redactText, redactUrl } from '@/lib/monitoring/redact'
import { routes } from '@/routes'
import { EMAIL, FORBIDDEN, JWT, PERSONAL_TEXT } from '@/test/personal-data'

const UUID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301'

test.each([
  ['an email', `user ${EMAIL} not found`, 'user [email] not found'],
  ['an encoded email', `user ${encodeURIComponent(EMAIL)} not found`, 'user [email] not found'],
  ['an email with accents', 'user hélène@exemple.test not found', 'user [email] not found'],
  ['a token', `bearer ${JWT} refused`, 'bearer [token] refused'],
  ['an identifier', `row ${UUID} refused`, 'row :id refused'],
  ['a token in a parameter', 'link #access_token=abc refused', 'link #access_token=[filtered]'],
  [
    'a code in a parameter',
    'link ?code=abc&next=1 refused',
    'link ?code=[filtered]&next=[filtered] refused',
  ],
  ['a token hash', 'link ?token_hash=abc refused', 'link ?token_hash=[filtered]'],
  [
    'a web address',
    `GET https://jean:pass@api.example.test/rest/v1/vehicles/42?email=eq.${EMAIL}#top failed`,
    'GET https://api.example.test/rest/v1/vehicles/:id failed',
  ],
])('redactText removes %s', (_case, text, expected) => {
  expect(redactText(text)).toBe(expected)
})

test.each([
  '06 39 98 12 34',
  '0639981234',
  '06.39.98.12.34',
  '06-39-98-12-34',
  '01 99 00 12 34',
  '+33 6 39 98 12 34',
  '+33639981234',
  '+33 (0)6 39 98 12 34',
  '0033 6 39 98 12 34',
  '%2B33639981234',
  '06 39 98 12 34',
])('redactText removes the phone number %s', (phone) => {
  expect(redactText(`call ${phone}, please`)).toBe('call [phone], please')
})

test.each(['AB-123-CD', 'AB 123 CD', 'AB123CD', 'ab-123-cd', 'ab123cd', 'ab 123 cd', '1234 AB 75'])(
  'redactText removes the license plate %s',
  (plate) => {
    expect(redactText(`vehicle ${plate}, sold`)).toBe('vehicle [plate], sold')
    expect(redactText(`photo_${plate}.jpg`)).toBe('photo_[plate].jpg')
  },
)

test.each([
  'Prix : 15 990 €',
  'Prix : 15990.00 EUR',
  'Kilométrage : 120 000 km',
  'Plus de 120 km',
  'Année 2019',
  'Du 13/12/2026 au 14/12/2026',
  "Cannot read properties of undefined (reading 'map')",
  'HTTP 500 in 1234 ms',
])('redactText keeps "%s"', (text) => {
  expect(redactText(text)).toBe(text)
})

test('redactText removes every value of a longer text', () => {
  const text = redactText(PERSONAL_TEXT)

  for (const value of FORBIDDEN) expect(text).not.toContain(value)
})

test.each([
  ['/vehicules/nouveau', '/vehicules/nouveau'],
  ['/', '/'],
  ['/vehicules?email=a@b.test#access_token=abc', '/vehicules'],
  ['/vehicules/42/photos', '/vehicules/:id/photos'],
  [`/vehicules/${UUID}`, '/vehicules/:id'],
  ['/vehicules/AB-123-CD', '/vehicules/:id'],
  ['/garage/jean.dupont%40example.test', '/garage/:id'],
  ['/rest/v1/vehicle_photos', '/rest/v1/vehicle_photos'],
  ['/storage/v1/object/sign/vehicles/garage/front.jpg', '/storage/v1/object/sign/vehicles'],
  ['/storage/v1/object/vehicles/garage/front.jpg', '/storage/v1/object/vehicles'],
  ['/storage/v1/render/image/public/logos/garage.png', '/storage/v1/render/image/public/logos'],
])('redactPath turns %s into %s', (path, expected) => {
  expect(redactPath(path)).toBe(expected)
})

test.each([
  ['https://app.example.test/vehicules/42?a=1#b', 'https://app.example.test/vehicules/:id'],
  ['https://jean:pass@app.example.test:8443/', 'https://app.example.test:8443/'],
  ['data:image/png;base64,AAAA', '[url]'],
  ['blob:https://app.example.test/42', '[url]'],
  ['not an address', '[url]'],
])('redactUrl turns %s into %s', (url, expected) => {
  expect(redactUrl(url)).toBe(expected)
})

test.each([
  ['a phone number', 'GET /vehicles/06%2039%2098%2012%2034 failed', 'GET /vehicles/[phone] failed'],
  ['a plate', 'GET /vehicles/AB%20123%20CD failed', 'GET /vehicles/[plate] failed'],
  ['an old plate', 'GET /vehicles/1234%20AB%2075 failed', 'GET /vehicles/[plate] failed'],
  ['a token', 'link access_token%3Dabc refused', 'link access_token=[filtered]'],
  [
    'an address',
    'to https%3A%2F%2Fapp.example.test%2Fgarages%2F42%3Fa%3D1 refused',
    'to https://app.example.test/garages/:id refused',
  ],
])('redactText removes %s from encoded text', (_case, text, expected) => {
  expect(redactText(text)).toBe(expected)
})

test('redactText reads a text with an invalid encoding', () => {
  expect(redactText(`100% of %E9 for ${EMAIL}`)).toBe('100% of %E9 for [email]')
})

test('an encoded space does not cut an address before its end', () => {
  expect(redactText('GET https://api.example.test/garages/jean%20dupont/42 failed')).toBe(
    'GET https://api.example.test/garages/:id/:id failed',
  )
})

test.each(['1234 ab 75', '1234ab75', '1234-ab-75'])(
  'redactText removes the old plate %s',
  (plate) => {
    expect(redactText(`vehicle ${plate}, sold`)).toBe('vehicle [plate], sold')
  },
)

test('redactText removes a phone number written with slashes', () => {
  expect(redactText('call 06/39/98/12/34, please')).toBe('call [phone], please')
})

test.each([
  ['{"refresh_token":"opaque-value"}', 'opaque-value'],
  ['password: opaque-value', 'opaque-value'],
])('redactText removes the secret of %s', (text, secret) => {
  expect(redactText(text)).not.toContain(secret)
})

test.each([
  'Photo 3 sur 10',
  'De 5 à 10, 5 to 10, 10 et 12',
  '120 km 50 restants',
  'Le 01/12/2026 14:30',
  'Error code: 500',
])('redactText still keeps "%s"', (text) => {
  expect(redactText(text)).toBe(text)
})

test.each([
  String.raw`{\"refresh_token\":\"opaque-value\"}`,
  'password: "first opaque-value"',
  String.raw`password: "first \" opaque-value"`,
  'password="first opaque-value"',
  "secret = 'first opaque-value'",
  'token: Bearer opaque-value',
  'Authorization: Basic opaque-value',
])('redactText removes the whole secret of %s', (text) => {
  expect(redactText(text)).not.toContain('opaque-value')
})

test('redactText keeps what follows a secret', () => {
  expect(redactText('{"refresh_token":"opaque-value","status":401}')).toBe(
    '{"refresh_token":[filtered],"status":401}',
  )
})

test.each(['1234-la-75', '1234la75', '1234-cv-75', '1234 la-75'])(
  'redactText removes the old plate %s, whose letters are a word',
  (plate) => {
    expect(redactText(`vehicle ${plate}, sold`)).toBe('vehicle [plate], sold')
  },
)

test('redactText reads a text encoded several times', () => {
  const twice = encodeURIComponent(encodeURIComponent('06 39 98 12 34'))

  expect(redactText(`GET /vehicles/${twice} failed`)).toBe('GET /vehicles/[phone] failed')
})

test.each([
  'token=Bearer opaque-value',
  String.raw`password=\"first opaque-value\"`,
  'client_secret: opaque-value',
])('redactText removes the whole secret of %s, whatever the separator', (text) => {
  expect(redactText(text)).not.toContain('opaque-value')
})

test.each([
  'InvalidPassword: password: opaque-value',
  'client_secret: password="first opaque-value"',
  'InvalidToken: refresh_token: opaque-value',
  "token: {access_token: 'opaque-value'}",
  '{"tokens":["first","opaque-value"]}',
  'password: first second opaque-value',
  'password: "first opaque-value',
  'Authorization: Digest opaque-value',
  'x-api-key: opaque-value',
])('redactText removes everything that may belong to the secret of %s', (text) => {
  expect(redactText(text)).not.toContain('opaque-value')
})

test('redactText keeps what follows a quoted secret when it reads the text again', () => {
  expect(redactText('{"refresh_token":"opaque-value","path":"a%20b"}')).toBe(
    '{"refresh_token":[filtered],"path":"a b"}',
  )
})

test.each([
  ['/inconnu/jean-dupont', '/:id/:id'],
  ['/vehicules/jean-dupont', '/vehicules/:id'],
  ['/rest/v1/garages/jean-dupont', '/rest/v1/garages/:id'],
  ['/rest/v1/rpc/create_garage', '/rest/v1/rpc/create_garage'],
  ['/auth/v1/token', '/auth/v1/token'],
  ['/functions/v1/send-email/jean-dupont', '/functions/v1/send-email/:id'],
  ['/rest/jean-dupont', '/:id/:id'],
])('redactPath keeps only the known words of %s', (path, expected) => {
  expect(redactPath(path)).toBe(expected)
})

test('redactPath keeps every fixed address of the application', () => {
  const addresses = (list: RouteObject[]): string[] =>
    list.flatMap(({ path, children }) => [...(path ? [path] : []), ...addresses(children ?? [])])
  // A parameter or a wildcard is never a fixed word.
  const fixed = addresses(routes).map((path) => path.replace(/\/?[:*].*$/, ''))

  expect(fixed).toContain('/vehicules/nouveau')
  for (const path of fixed) expect(redactPath(path)).toBe(path)
})
