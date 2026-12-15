// Runs the OpenAI adapter of the pre-fill on reference photos and prints the score.
// Usage: OPENAI_API_KEY=… node evals/prefill/run.ts <folder>
// The folder holds the photos and `labels.json` (see score.ts). Photos are never committed.

import { readFile } from 'node:fs/promises'
import { extname, join } from 'node:path'

import { createOpenAiVision } from '../../supabase/functions/prefill-vehicle/openai.ts'
import { PROVIDER_TIMEOUT_MS } from '../../supabase/functions/prefill-vehicle/prefill.ts'
import { validate } from '../../supabase/functions/prefill-vehicle/vision.ts'
import { parseLabels, type Result, score } from './score.ts'

const TYPES: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
}

const folder = process.argv[2]
const apiKey = process.env.OPENAI_API_KEY
if (!folder || !apiKey) {
  console.error(
    'Usage: OPENAI_API_KEY=… node evals/prefill/run.ts <folder of photos and labels.json>',
  )
  process.exit(2)
}

const vision = createOpenAiVision(apiKey)
const labels = parseLabels(await readFile(join(folder, 'labels.json'), 'utf8'))
const results: Result[] = []

// One at a time, with the deadline of the function: a slow answer counts as missed.
for (const { file } of labels) {
  const type = TYPES[extname(file).toLowerCase()]
  if (!type) throw new Error(`${file}: JPEG, PNG or WebP only`)
  const bytes = new Uint8Array(await readFile(join(folder, file)))
  try {
    const output = await vision.suggest(bytes, type, AbortSignal.timeout(PROVIDER_TIMEOUT_MS))
    results.push({ file, make_model: validate(output)?.make_model ?? null })
  } catch (error) {
    console.error(`${file}: ${error instanceof Error ? error.message : 'failed'}`)
    results.push({ file, make_model: null })
  }
}

const report = score(labels, results)
const percent = (count: number) => `${Math.round((100 * count) / report.total)} %`
console.table(report.rows)
console.log(`Make: ${report.make}/${report.total} (${percent(report.make)})`)
console.log(`Make and model: ${report.makeModel}/${report.total} (${percent(report.makeModel)})`)
