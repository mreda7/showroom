import { expect, test } from 'vitest'

import { afterCursor, summarize } from '@/lib/vehicle-list'

const ID = '00000000-0000-4000-8000-000000000020'

test('the cursor keeps the microseconds of the server, between quotes', () => {
  const createdAt = '2026-12-16T10:00:00.123456+00:00'

  expect(afterCursor({ createdAt, id: ID })).toBe(
    `created_at.lt."${createdAt}",and(created_at.eq."${createdAt}",id.lt.${ID})`,
  )
})

const row = (
  status: 'processing' | 'completed' | 'failed',
  photos = ['u/v/0.jpg', 'u/v/1.jpg'],
  photosExpireAt: string | null = null,
) => ({
  id: ID,
  title: 'Peugeot 308',
  status,
  created_at: '2026-12-16T10:00:00.123456+00:00',
  generated_photos: photos,
  photos_expire_at: photosExpireAt,
})

test.each([
  ['processing' as const, 'En cours', null],
  ['completed' as const, 'Terminé', 'u/v/0.jpg'],
  ['failed' as const, 'Échoué', null],
])('a %s vehicle says "%s", with the thumbnail %s', (status, label, thumbnailPath) => {
  expect(summarize(row(status))).toEqual({
    id: ID,
    title: 'Peugeot 308',
    status,
    label,
    createdAt: '2026-12-16T10:00:00.123456+00:00',
    thumbnailPath,
  })
})

test('a completed vehicle without photo has no thumbnail', () => {
  expect(summarize(row('completed', [])).thumbnailPath).toBeNull()
})

const EXPIRY = '2027-02-14T10:00:00+00:00'

test('a completed vehicle whose photos expired says "Photos expirées", without a thumbnail', () => {
  const summary = summarize(row('completed', undefined, EXPIRY), new Date(EXPIRY))

  expect(summary.label).toBe('Photos expirées')
  expect(summary.thumbnailPath).toBeNull()
})

test('a completed vehicle before the expiry keeps "Terminé" and its thumbnail', () => {
  const summary = summarize(
    row('completed', undefined, EXPIRY),
    new Date('2027-02-14T09:59:59.999Z'),
  )

  expect(summary.label).toBe('Terminé')
  expect(summary.thumbnailPath).toBe('u/v/0.jpg')
})
