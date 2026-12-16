// Runs one task of a vehicle pack: one photo, or the listing. The database queues one call per task,
// with the worker secret; the function claims the task, answers at once, and works after the answer.
// Each provider call is retried once if time remains before the deadline. The database completes or
// fails the pack (`complete_vehicle_task`), and a pack still processing after 5 minutes is failed by
// its sweep. See supabase/migrations/*_vehicle_pack_tasks.sql.

import type { ImageProcessor } from './image-provider.ts'
import type { ListingWriter } from './listing-provider.ts'

export type Decor = 'modern_showroom' | 'bright_studio' | 'clean_outdoor'
export type Outcome = 'ignored' | 'waiting' | 'completed' | 'failed'
/** Counters of a provider, for the costs (BON-249). */
export type Usage = Record<string, number>
/** `{ title, hook, bullets, call_to_action }`, checked by the listing provider. */
export type AdCopy = Record<string, unknown>

export interface Specs {
  year: number | null
  mileage: number | null
  fuel_gearbox: string | null
  price: number | null
  notes: string | null
}

/** A claimed task, with everything the worker needs, read from the database. */
export interface Task {
  id: string
  vehicleId: string
  owner: string
  kind: 'photo' | 'listing'
  /** Null for the listing. */
  position: number | null
  /** A name in raw-uploads; null for the listing. */
  sourcePath: string | null
  title: string | null
  specs: Specs
  preset: Decor
  maskPlate: boolean
  garageName: string | null
  /** For the listing only, else null: the phone of the owner, and the pre-fill of the draft. */
  garagePhone: string | null
  bodyStyle: string | null
  color: string | null
}

export interface Result {
  succeeded: boolean
  outputPath: string | null
  adCopy: AdCopy | null
  usage: Usage
  attempts: number
}

/** What the function needs from Supabase, so that this file holds only the rules. */
export interface Store {
  /** Pending to running; null when the task is not pending or its pack ended. */
  claim(taskId: string): Promise<Task | null>
  /** From raw-uploads. */
  download(path: string): Promise<Uint8Array>
  /** The logo of the owner's garage, from garage-logos; null without one. Absent: no logo. */
  logo?(owner: string): Promise<Uint8Array | null>
  /** To showroom-outputs, as a JPEG. */
  upload(path: string, image: Uint8Array): Promise<void>
  /** One file of showroom-outputs. */
  remove(path: string): Promise<void>
  /** Every file of showroom-outputs of the vehicle. */
  removeOutputs(owner: string, vehicleId: string): Promise<void>
  complete(taskId: string, result: Result): Promise<Outcome>
}

export interface Deps {
  store: Store
  /** The providers of the environment, for this task. */
  providers(task: Task): { image: ImageProcessor; listing: ListingWriter }
}

/** A provider failure, known by its code only: its message may echo the input. */
export class ProviderError extends Error {
  constructor(
    readonly code: string,
    message = code,
  ) {
    super(message)
  }
}

/** Under the 150 s of a Supabase Edge Function on the Free plan, with time to record the result. */
export const DEADLINE_MS = 140_000
const MAX_ATTEMPTS = 2
const IS_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

function json(body: object, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

/** Logs only the code and the status: never a path, a user, a note or a provider message. */
function fail(
  error: 'unauthorized' | 'invalid_input' | 'method_not_allowed' | 'unexpected',
  status: number,
) {
  console.error(JSON.stringify({ error, status }))
  return json({ error }, status)
}

const encoder = new TextEncoder()

/** Compares the digests, so that the time depends on neither the length nor the content. */
async function sameSecret(given: string, expected: string): Promise<boolean> {
  const digest = async (text: string) =>
    new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text)))
  const [a, b] = await Promise.all([digest(given), digest(expected)])
  let diff = 0
  a.forEach((byte, index) => (diff |= byte ^ (b[index] ?? 0)))
  return diff === 0
}

function codeOf(error: unknown, signal: AbortSignal): string {
  if (signal.aborted) return 'timeout'
  return error instanceof ProviderError ? error.code : 'provider_error'
}

/** One attempt: the output of the task, which passed every check of its provider. */
async function attempt(
  task: Task,
  deps: Deps,
  { image, listing }: ReturnType<Deps['providers']>,
  signal: AbortSignal,
): Promise<{ image?: Uint8Array; adCopy?: AdCopy; usage: Usage }> {
  if (task.kind === 'listing') {
    const facts = {
      ...task.specs,
      title: task.title,
      phone: task.garagePhone,
      body_style: task.bodyStyle,
      color: task.color,
    }
    return listing.write({ facts, signal })
  }
  const source = await deps.store.download(task.sourcePath ?? '')
  // The masking step: the logo or the name is drawn over the plates, and the output is checked before
  // it is returned. Nothing is stored before that check passes.
  const logo = task.maskPlate ? ((await deps.store.logo?.(task.owner)) ?? null) : null
  return image.process({
    image: source,
    decor: task.preset,
    maskPlate: task.maskPlate,
    garage: { name: task.garageName, logo },
    signal,
  })
}

/**
 * Runs the task until `deadline` (a time in ms), then records its result. Returns the outcome, or null
 * when the database could not record it: the sweep fails the pack then.
 */
export async function runTask(task: Task, deps: Deps, deadline: number): Promise<Outcome | null> {
  const started = Date.now()
  const { kind } = task
  let attempts = 0
  let output: { image?: Uint8Array; adCopy?: AdCopy; usage: Usage } | null = null
  let error = 'timeout'
  // The same providers for both attempts.
  const providers = deps.providers(task)

  while (attempts < MAX_ATTEMPTS && !output) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) break
    attempts += 1
    const signal = AbortSignal.timeout(remaining)
    try {
      output = await attempt(task, deps, providers, signal)
    } catch (caught) {
      error = codeOf(caught, signal)
      // The timer may fire a millisecond before Date.now() reaches the deadline: no retry after it.
      if (signal.aborted) break
    }
  }

  let outputPath: string | null = null
  if (output?.image) {
    outputPath = `${task.owner}/${task.vehicleId}/${task.position}.jpg`
    try {
      await deps.store.upload(outputPath, output.image)
    } catch {
      output = null
      outputPath = null
      error = 'storage_error'
    }
  }

  const succeeded = output !== null
  let status: Outcome
  try {
    status = await deps.store.complete(task.id, {
      succeeded,
      outputPath,
      adCopy: output?.adCopy ?? null,
      usage: output?.usage ?? {},
      attempts,
    })
  } catch {
    console.error(JSON.stringify({ error: 'unexpected', kind, duration: Date.now() - started }))
    return null
  }
  const duration = Date.now() - started
  if (succeeded) console.log(JSON.stringify({ status, kind, duration }))
  else console.error(JSON.stringify({ error, status, kind, duration }))

  // Nothing of an ended pack stays: a late output, or every output of the pack that this task failed.
  try {
    if (status === 'ignored' && outputPath) await deps.store.remove(outputPath)
    if (status === 'failed') await deps.store.removeOutputs(task.owner, task.vehicleId)
  } catch {
    // The client cannot read the outputs of an ended pack; the expiry of BON-254 deletes them.
    console.error(JSON.stringify({ error: 'storage_error', status, kind }))
  }
  return status
}

/**
 * `secret` is VEHICLE_PACK_TASK_SECRET: empty, it refuses every call. `waitUntil` keeps the work alive
 * after the answer.
 */
export async function handleTask(
  request: Request,
  deps: Deps & { secret: string; waitUntil: (work: Promise<unknown>) => void },
): Promise<Response> {
  const deadline = Date.now() + DEADLINE_MS
  if (request.method !== 'POST') return fail('method_not_allowed', 405)
  const given = /^Bearer (.*)$/.exec(request.headers.get('Authorization') ?? '')?.[1] ?? ''
  if (!deps.secret || !(await sameSecret(given, deps.secret))) return fail('unauthorized', 401)

  let taskId: unknown
  try {
    taskId = ((await request.json()) as { taskId?: unknown } | null)?.taskId
  } catch {
    return fail('invalid_input', 400)
  }
  if (typeof taskId !== 'string' || !IS_UUID.test(taskId)) return fail('invalid_input', 400)

  try {
    const task = await deps.store.claim(taskId)
    if (!task) return json({ ignored: true }, 200)
    deps.waitUntil(runTask(task, deps, deadline))
    return json({ accepted: true }, 202)
  } catch {
    return fail('unexpected', 500)
  }
}
