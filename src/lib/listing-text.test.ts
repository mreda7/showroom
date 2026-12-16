import { expect, test } from 'vitest'

import { listingText } from '@/lib/listing-text'

const AD_COPY = {
  title: 'Peugeot 308 1.5 BlueHDi',
  hook: 'Une compacte sobre et bien entretenue.',
  bullets: ['Première main', 'Carnet d’entretien à jour'],
  callToAction: 'Contactez-nous au 06 39 98 12 34.',
}

test('the listing is the title, the hook, the bullets and the call-to-action, apart', () => {
  expect(listingText(AD_COPY)).toBe(
    [
      'Peugeot 308 1.5 BlueHDi',
      '',
      'Une compacte sobre et bien entretenue.',
      '',
      '- Première main',
      '- Carnet d’entretien à jour',
      '',
      'Contactez-nous au 06 39 98 12 34.',
    ].join('\n'),
  )
})

test('a listing without bullets keeps one blank line between its parts', () => {
  expect(listingText({ ...AD_COPY, bullets: [] })).toBe(
    'Peugeot 308 1.5 BlueHDi\n\nUne compacte sobre et bien entretenue.\n\nContactez-nous au 06 39 98 12 34.',
  )
})
