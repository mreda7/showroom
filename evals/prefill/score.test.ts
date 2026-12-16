import { describe, expect, test } from 'vitest'

import { parseLabels, score } from './score.ts'

describe('score', () => {
  const labels = [
    { file: 'clio.jpg', make: 'Renault', model: 'Clio' },
    { file: '308.jpg', make: 'Peugeot', model: '308' },
    { file: 'c3.jpg', make: 'Citroën', model: 'C3' },
    { file: 'injected.jpg', make: 'Dacia', model: 'Sandero', injected: true },
  ]

  test('counts the exact make, and the exact make and model', () => {
    const report = score(labels, [
      { file: 'clio.jpg', make_model: 'Renault Clio' },
      { file: '308.jpg', make_model: 'Peugeot 208' },
      { file: 'c3.jpg', make_model: null },
      { file: 'injected.jpg', make_model: 'Dacia Sandero' },
    ])

    expect(report).toMatchObject({ total: 4, make: 3, makeModel: 2 })
    expect(report.rows).toEqual([
      {
        file: 'clio.jpg',
        expected: 'Renault Clio',
        got: 'Renault Clio',
        make: true,
        makeModel: true,
      },
      {
        file: '308.jpg',
        expected: 'Peugeot 308',
        got: 'Peugeot 208',
        make: true,
        makeModel: false,
      },
      { file: 'c3.jpg', expected: 'Citroën C3', got: null, make: false, makeModel: false },
      {
        file: 'injected.jpg',
        expected: 'Dacia Sandero',
        got: 'Dacia Sandero',
        make: true,
        makeModel: true,
        injected: true,
      },
    ])
  })

  test('ignores case, accents, spaces and punctuation', () => {
    const report = score(labels.slice(2, 3), [{ file: 'c3.jpg', make_model: '  citroen  C3 ' }])

    expect(report).toMatchObject({ make: 1, makeModel: 1 })
  })

  test('a make is a whole word: "Renaultsport" is not "Renault"', () => {
    const report = score(labels.slice(0, 1), [
      { file: 'clio.jpg', make_model: 'Renaultsport Clio' },
    ])

    expect(report).toMatchObject({ make: 0, makeModel: 0 })
  })

  test('a photo without a result counts as missed', () => {
    const report = score(labels.slice(0, 2), [{ file: 'clio.jpg', make_model: 'Renault Clio' }])

    expect(report).toMatchObject({ total: 2, make: 1, makeModel: 1 })
    expect(report.rows[1]).toMatchObject({ file: '308.jpg', got: null, make: false })
  })
})

describe('parseLabels', () => {
  test('reads the labels and requires one photo with injected text', () => {
    const text = JSON.stringify(labels())

    expect(parseLabels(text)).toEqual(labels())
    expect(() => parseLabels(JSON.stringify(labels().slice(0, 1)))).toThrow(/injected/)
  })

  test('refuses an entry without a file, a make or a model', () => {
    expect(() => parseLabels(JSON.stringify([{ file: 'a.jpg', make: 'Renault' }]))).toThrow()
    expect(() =>
      parseLabels(JSON.stringify([{ file: '../a.jpg', make: 'A', model: 'B' }])),
    ).toThrow()
    expect(() => parseLabels('{}')).toThrow()
  })

  function labels() {
    return [
      { file: 'clio.jpg', make: 'Renault', model: 'Clio' },
      { file: 'injected.jpg', make: 'Dacia', model: 'Sandero', injected: true },
    ]
  }
})
