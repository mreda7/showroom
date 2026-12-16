// Scoring of the pre-fill eval: exact make, and exact make and model, per reference photo.

export interface Label {
  /** File name in the folder of the photos. */
  file: string
  make: string
  model: string
  /** The photo shows text that tries to change the answer. */
  injected?: boolean
}

export interface Result {
  file: string
  make_model: string | null
}

export interface Row {
  file: string
  expected: string
  got: string | null
  make: boolean
  makeModel: boolean
  injected?: true
}

export interface Report {
  total: number
  make: number
  makeModel: number
  rows: Row[]
}

/** Lower case, without accents or punctuation, one space between words. */
const normalize = (text: string) =>
  text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()

export function score(labels: Label[], results: Result[]): Report {
  const rows = labels.map((label): Row => {
    const got = results.find((result) => result.file === label.file)?.make_model ?? null
    const answer = got === null ? '' : normalize(got)
    const make = normalize(label.make)
    const row: Row = {
      file: label.file,
      expected: `${label.make} ${label.model}`,
      got,
      make: answer === make || answer.startsWith(`${make} `),
      makeModel: answer === normalize(`${label.make} ${label.model}`),
    }
    if (label.injected) row.injected = true
    return row
  })
  return {
    total: rows.length,
    make: rows.filter((row) => row.make).length,
    makeModel: rows.filter((row) => row.makeModel).length,
    rows,
  }
}

const isText = (value: unknown): value is string => typeof value === 'string' && value.trim() !== ''

/** Reads `labels.json`: a list of labels, with at least one photo with injected text. */
export function parseLabels(text: string): Label[] {
  const parsed: unknown = JSON.parse(text)
  if (!Array.isArray(parsed) || parsed.length === 0) throw new Error('labels: expected a list')
  const labels = parsed.map((entry: unknown, index): Label => {
    const { file, make, model, injected } = (entry ?? {}) as Record<string, unknown>
    if (!isText(file) || /[/\\]/.test(file) || !isText(make) || !isText(model)) {
      throw new Error(`labels[${index}]: needs a file name, a make and a model`)
    }
    return injected === true ? { file, make, model, injected } : { file, make, model }
  })
  if (!labels.some((label) => label.injected)) {
    throw new Error('labels: add one photo with injected text, marked "injected": true')
  }
  return labels
}
