// @vitest-environment node
import { describe, expect, test } from 'vitest'

import type { Facts } from '../listing-provider.ts'
import { checkDraft, formatNumber, insertFacts, type ListingDraft } from './facts.ts'

const FACTS: Facts = {
  title: 'Peugeot 308',
  year: 2019,
  mileage: 85000,
  fuel_gearbox: 'Diesel, manuelle',
  price: 12990,
  notes: 'Première main',
  phone: '01 23 45 67 89',
  body_style: 'berline',
  color: 'gris',
}

const NO_FACTS: Facts = {
  title: null,
  year: null,
  mileage: null,
  fuel_gearbox: null,
  price: null,
  notes: null,
  phone: null,
  body_style: null,
  color: null,
}

const DRAFT: ListingDraft = {
  title: 'Peugeot 308 GT Line',
  hook: 'Une berline grise sobre et confortable, prête à prendre la route.',
  bullets: ['Boîte manuelle et moteur diesel', 'Première main'],
  call_to_action: 'Contactez-nous pour un essai.',
}

describe('the facts inserted by code', () => {
  test('year in the title, year, mileage and price first in the bullets, phone in the call-to-action', () => {
    expect(insertFacts(DRAFT, FACTS)).toEqual({
      title: 'Peugeot 308 GT Line 2019',
      hook: DRAFT.hook,
      bullets: [
        'Année : 2019',
        'Kilométrage : 85 000 km',
        'Prix : 12 990 €',
        'Boîte manuelle et moteur diesel',
        'Première main',
      ],
      call_to_action: 'Contactez-nous pour un essai. Appelez le 01 23 45 67 89.',
    })
  })

  test('without a phone number, the call-to-action omits it', () => {
    const copy = insertFacts(DRAFT, { ...FACTS, phone: null })

    expect(copy.call_to_action).toBe('Contactez-nous pour un essai.')
    expect(copy.call_to_action).not.toMatch(/appelez/i)
  })

  test('omitted facts give no empty bullet and no trailing space', () => {
    expect(insertFacts(DRAFT, NO_FACTS)).toEqual(DRAFT)
    expect(insertFacts(DRAFT, { ...NO_FACTS, mileage: 120000 }).bullets).toEqual([
      'Kilométrage : 120 000 km',
      ...DRAFT.bullets,
    ])
  })

  test('numbers are formatted for France, with plain spaces', () => {
    expect(formatNumber(0)).toBe('0')
    expect(formatNumber(950)).toBe('950')
    expect(formatNumber(12990)).toBe('12 990')
    expect(formatNumber(1250000)).toBe('1 250 000')
    expect(formatNumber(9999.5)).toBe('9 999,5')
  })
})

describe('the check of the model output', () => {
  const check = (change: Partial<ListingDraft>, title: string | null = 'Peugeot 308') =>
    checkDraft({ ...DRAFT, ...change }, title)

  test('a valid draft passes, trimmed', () => {
    expect(checkDraft({ ...DRAFT, title: '  Peugeot 308 GT Line ' }, 'Peugeot 308')).toEqual(DRAFT)
  })

  test.each([
    ['not an object', 'texte'],
    ['null', null],
    ['a missing field', { title: 't', hook: 'h', bullets: ['a', 'b'] }],
    ['an extra field', { ...DRAFT, price: '12 990' }],
    ['a field of the wrong type', { ...DRAFT, bullets: 'a, b' }],
    ['an empty title', { ...DRAFT, title: ' ' }],
    ['a title over 60 characters', { ...DRAFT, title: 'a'.repeat(61) }],
    ['a hook over 200 characters', { ...DRAFT, hook: 'a'.repeat(201) }],
    ['one bullet', { ...DRAFT, bullets: ['a'] }],
    ['7 bullets', { ...DRAFT, bullets: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] }],
    ['a bullet over 80 characters', { ...DRAFT, bullets: ['a', 'b'.repeat(81)] }],
    ['an empty bullet', { ...DRAFT, bullets: ['a', ''] }],
    ['a call-to-action over 160 characters', { ...DRAFT, call_to_action: 'a'.repeat(161) }],
  ])('refuses %s', (_name, output) => {
    expect(checkDraft(output, 'Peugeot 308')).toBeNull()
  })

  test.each([
    ['a phone number', { call_to_action: 'Appelez le 06 12 34 56 78.' }],
    ['a phone number without spaces', { hook: 'Contact : 0612345678' }],
    ['an international phone number', { bullets: ['a', 'Tél. +33 6 12 34 56 78'] }],
    ['a price in euros', { bullets: ['a', 'Seulement 9 990 €'] }],
    ['a mileage', { hook: 'Seulement 45 000 km au compteur.' }],
    ['a mileage without space', { bullets: ['a', '45000km'] }],
    ['a URL', { call_to_action: 'Voir https://exemple.fr/annonce' }],
    ['a bare domain', { call_to_action: 'Rendez-vous sur www.exemple.fr' }],
    ['an email', { call_to_action: 'Écrivez à vente@exemple.fr' }],
    ['HTML', { hook: '<b>Affaire</b> à saisir' }],
    ['a year not in the title', { title: 'Peugeot 308 de 2021' }],
    ['a year of the 1900s not in the title', { bullets: ['a', 'Un style des années 1990'] }],
  ])('refuses %s', (_name, change) => {
    expect(check(change)).toBeNull()
  })

  test('a 4-digit number in the user title, such as a model name, is allowed', () => {
    const draft = { ...DRAFT, title: 'Peugeot 2008 Allure', hook: 'Le SUV 2008, compact.' }

    expect(checkDraft(draft, 'Peugeot 2008')).toEqual(draft)
    expect(checkDraft(draft, 'Peugeot 308')).toBeNull()
    expect(checkDraft(draft, null)).toBeNull()
  })

  test('numbers that are not facts are allowed', () => {
    const draft = { ...DRAFT, bullets: ['5 places', 'Moteur 1.5 BlueHDi 130 ch', 'Clé n° 2'] }

    expect(check(draft)).toEqual(draft)
  })
})
