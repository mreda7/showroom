import { vi } from 'vitest'

import { JWT } from '@/test/personal-data'

interface AuthRequest {
  path: string
  redirectTo: string | null
  body: Record<string, unknown>
}

/** What the browser sent to the auth server, in order. */
export const requests: AuthRequest[] = []
/** The scope of each sign-out that reached the network. */
export const signOuts: (string | null)[] = []

export const refusal = (status: number, code: string, msg = 'Refused') => ({
  status,
  body: { code: status, error_code: code, msg },
})

const USER = { id: 'fictitious-user', aud: 'authenticated', email: 'owner@example.test' }
const SESSION = {
  access_token: JWT,
  refresh_token: 'fictitious-refresh',
  token_type: 'bearer',
  expires_in: 3600,
  expires_at: 4_102_444_800,
  user: USER,
}

type Answer = { status: number; body: unknown } | 'offline' | 'pending'

interface ProfileRequest {
  method: string
  query: URLSearchParams
  body?: unknown
}

/** What the browser sent about the profile of the garage, in order. */
export const profileRequests: ProfileRequest[] = []

function respond(answer: Answer): Promise<Response> {
  if (answer === 'pending') return new Promise<Response>(() => undefined)
  if (answer === 'offline') return Promise.reject(new TypeError('Failed to fetch'))
  // As the real servers: the Functions client only reads JSON with this type.
  return Promise.resolve(
    new Response(JSON.stringify(answer.body), {
      status: answer.status,
      headers: { 'Content-Type': 'application/json' },
    }),
  )
}

const settings = (google: boolean): Answer => ({ status: 200, body: { external: { google } } })

interface Profile {
  garageName: string | null
  phone?: string | null
  logoPath?: string | null
}

/** The answer of the server to a read of this profile. */
export const profile = ({ garageName, phone = null, logoPath = null }: Profile): Answer => ({
  status: 200,
  body: [{ garage_name: garageName, phone, logo_path: logoPath }],
})

/** The path that the function `garage-logo` gives to the logo of the fictitious user. */
export const LOGO_PATH = 'fictitious-user/logo'

interface FileRequest {
  /** The type that the browser declared. */
  type: string | null
  size: number
  /** The user that the page asked for. */
  owner: string | null
}

/** What the browser sent to the function `garage-logo`, in order. */
export const logoRequests: FileRequest[] = []
/** The paths whose signed URL the browser asked for, in order. */
export const signRequests: { path: string; expiresIn: unknown }[] = []

interface RawUploadRequest {
  type: string | null
  size: number
  owner: string | null
  draftId: string | null
  photoId: string | null
}

/** What the browser sent to the function `raw-upload`, in order. */
export const rawUploadRequests: RawUploadRequest[] = []
/** The paths that the browser asked Storage to delete from `raw-uploads`, in order. */
export const rawDeletes: string[] = []
/** The paths of `raw-uploads` whose signed URL the browser asked for, in order. */
export const rawSignRequests: { path: string; expiresIn: unknown }[] = []
interface PrefillRequest {
  owner: string | null
  body: unknown
}

/** What the browser sent to the function `prefill-vehicle`, in order. */
export const prefillRequests: PrefillRequest[] = []
/** The answer of `prefill-vehicle` with a suggestion, as the function gives it. */
export const suggestion = (makeModel: string): Answer => ({
  status: 200,
  body: { suggestion: { make_model: makeModel } },
})
/** The queries of the browser on the credit balances, in order. */
export const creditRequests: URLSearchParams[] = []

/** The answer of the server to a read of the balances: no row when nothing is given. */
export const credits = (
  balance?: Partial<{ subscription: number; trial: number; purchase: number }>,
): Answer => {
  if (!balance) return { status: 200, body: [] }
  const { subscription = 0, trial = 0, purchase = 0 } = balance
  return {
    status: 200,
    body: [{ balance: subscription + trial + purchase, subscription, trial, purchase }],
  }
}

/** The vehicle that `generate-vehicle-pack` creates by default. */
export const VEHICLE_ID = '6f1c2b3a-4d5e-4f60-8a7b-9c0d1e2f3a4b'

interface VehicleRow {
  id: string
  title: string | null
  status: 'processing' | 'completed' | 'failed'
  original_photos: string[]
  generated_photos: string[]
  ad_copy: { title: string; hook: string; bullets: string[]; call_to_action: string } | null
  photos_expire_at: string | null
  created_at: string
}

/** The answer of the server to a read of the vehicle: one row, processing unless told otherwise. */
export const vehicle = (values: Partial<VehicleRow> = {}): Answer => ({
  status: 200,
  body: [
    {
      id: VEHICLE_ID,
      title: null,
      status: 'processing',
      original_photos: [`${USER.id}/draft/photo-1`],
      generated_photos: [],
      ad_copy: null,
      photos_expire_at: null,
      created_at: '2026-12-16T10:00:00.123456+00:00',
      ...values,
    },
  ],
})

interface ListRow {
  id: string
  title: string | null
  status: 'processing' | 'completed' | 'failed'
  created_at: string
  generated_photos: string[]
  photos_expire_at: string | null
}

/** A row of the list of vehicles, as the server gives it: completed, of 16 December 2026. */
export const listRow = (index: number, values: Partial<ListRow> = {}): ListRow => {
  const id = `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`
  return {
    id,
    title: `Véhicule ${index}`,
    status: 'completed',
    created_at: '2026-12-16T10:00:00.123456+00:00',
    generated_photos: [`${USER.id}/${id}/0.jpg`, `${USER.id}/${id}/1.jpg`],
    photos_expire_at: null,
    ...values,
  }
}

/** The answer of the server to a read of the list of vehicles. */
export const vehicleList = (...rows: ListRow[]): Answer => ({ status: 200, body: rows })

interface PackRequest {
  owner: string | null
  body: Record<string, unknown>
}

/** What the browser sent to the function `generate-vehicle-pack`, in order. */
export const packRequests: PackRequest[] = []
/** The queries of the browser on the vehicles, in order. */
export const vehicleReads: URLSearchParams[] = []
/** The paths of `showroom-outputs` whose signed URL the browser asked for, in order. */
export const outputSignRequests: { path: string; expiresIn: unknown }[] = []
/** The paths of each batch of signed URLs of `showroom-outputs`, in order. */
export const outputBatchSigns: { paths: string[]; expiresIn: unknown }[] = []
/** The paths of `showroom-outputs` that the browser fetched through a signed URL, in order. */
export const outputFetches: string[] = []

/** The body of each call of the function `delete-vehicle`, in order. */
export const deleteVehicleRequests: unknown[] = []

/** The owner header and the body of each call of the function `delete-account`, in order. */
export const deleteAccountRequests: { owner: string | null; body: unknown }[] = []

interface DemoRequest {
  type: string | null
  decor: string | null
  size: number
}

/** What the browser sent to the function `demo-preview`, in order. */
export const demoRequests: DemoRequest[] = []

/** The query string and every header of each call of `demo-preview`, in order. */
export const demoCalls: { query: string; headers: Record<string, string> }[] = []

/** The 60 s signed URL of the watermarked preview, as `demo-preview` gives it. */
export const DEMO_PREVIEW_URL =
  'https://project.example.test/storage/v1/object/sign/demo-previews/demo/attempt.jpg?token=demo-token'

/** An offer as the function `offers` gives it. The amounts are fictitious, in cents. */
export interface OfferRow {
  id: 'discovery' | 'starter' | 'pro'
  kind: 'pack' | 'subscription'
  credits: number | null
  interval: 'month' | 'year' | null
  amountExclVat: number | null
  amountInclVat: number | null
  currency: 'eur'
  available: boolean
}

/** Fictitious offers: no real price in this repository. */
export const OFFER_ROWS: OfferRow[] = [
  {
    id: 'discovery',
    kind: 'pack',
    credits: 7,
    interval: null,
    amountExclVat: 1234,
    amountInclVat: 1481,
    currency: 'eur',
    available: true,
  },
  {
    id: 'starter',
    kind: 'subscription',
    credits: 11,
    interval: 'month',
    amountExclVat: 4321,
    amountInclVat: 5185,
    currency: 'eur',
    available: false,
  },
  {
    id: 'pro',
    kind: 'subscription',
    credits: 33,
    interval: 'month',
    amountExclVat: 9876,
    amountInclVat: 11851,
    currency: 'eur',
    available: false,
  },
]

/** The answer of `offers`: the fictitious offers, changed by `values`. */
export const offerList = (values: Partial<Record<OfferRow['id'], Partial<OfferRow>>> = {}) => ({
  status: 200,
  body: { offers: OFFER_ROWS.map((row) => ({ ...row, ...values[row.id] })) },
})

/** The Checkout page that the function `checkout` opens by default. */
export const CHECKOUT_URL = 'https://checkout.stripe.com/c/pay/cs_test_fictitious'

/** The method of each call of the function `offers`, in order. */
export const offerRequests: string[] = []
/** The owner header and the body of each call of the function `checkout`, in order. */
export const checkoutRequests: { owner: string | null; body: unknown }[] = []

/** The method and the query of each request of the browser on the credit ledger, in order. */
export const ledgerRequests: { method: string; query: URLSearchParams }[] = []

/** The answer of the server to a read of the ledger: the entry of this amount, or none. */
export const ledgerEntry = (amount?: number): Answer => ({
  status: 200,
  body: amount === undefined ? [] : [{ amount }],
})

/** The query of each read of the subscriptions by the browser, in order. */
export const subscriptionRequests: URLSearchParams[] = []

/** A row of `subscriptions` as the client reads it. Fictitious dates. */
export interface SubscriptionRow {
  plan: 'starter' | 'pro'
  status: string
  current_period_end: string
  cancel_at_period_end: boolean
}

/** The answer of the server to a read of the subscriptions: these rows, newest first. */
export const subscriptionRows = (...rows: Partial<SubscriptionRow>[]): Answer => ({
  status: 200,
  body: rows.map((row) => ({
    plan: 'starter',
    status: 'active',
    current_period_end: '2027-01-16T10:00:00+00:00',
    cancel_at_period_end: false,
    ...row,
  })),
})

/** The customer portal that the function `billing-portal` opens by default. */
export const PORTAL_URL = 'https://billing.stripe.com/p/session/test_fictitious'
/** The owner header and the body of each call of the function `billing-portal`, in order. */
export const portalRequests: { owner: string | null; body: unknown }[] = []

/** The paths of every Edge Function or `rpc` call of the browser, in order. */
export const serverCalls: string[] = []

/** The bytes that Storage gives for an object of `showroom-outputs`. */
export const outputBytes = (path: string) => new TextEncoder().encode(`photo ${path}`)

/** Stands for the auth server: the real client runs, only the network is replaced. */
export function startAuthServer() {
  requests.length = 0
  signOuts.length = 0
  profileRequests.length = 0
  logoRequests.length = 0
  signRequests.length = 0
  rawUploadRequests.length = 0
  rawDeletes.length = 0
  rawSignRequests.length = 0
  creditRequests.length = 0
  prefillRequests.length = 0
  packRequests.length = 0
  vehicleReads.length = 0
  outputSignRequests.length = 0
  outputFetches.length = 0
  outputBatchSigns.length = 0
  serverCalls.length = 0
  deleteVehicleRequests.length = 0
  deleteAccountRequests.length = 0
  demoRequests.length = 0
  demoCalls.length = 0
  let demoAnswer: Answer = { status: 200, body: { previewUrl: DEMO_PREVIEW_URL } }
  let heldDemo: Promise<void> | undefined
  offerRequests.length = 0
  checkoutRequests.length = 0
  ledgerRequests.length = 0
  subscriptionRequests.length = 0
  portalRequests.length = 0
  const subscriptionAnswers: Answer[] = []
  let subscriptionAnswer = subscriptionRows()
  let portalAnswer: Answer = { status: 200, body: { url: PORTAL_URL } }
  const ledgerAnswers: Answer[] = []
  let ledgerAnswer = ledgerEntry()
  const offerAnswers: Answer[] = []
  let offerAnswer: Answer = offerList()
  let checkoutAnswer: Answer = { status: 200, body: { url: CHECKOUT_URL, reused: false } }
  let deleteAccountAnswer: Answer = { status: 200, body: { deleted: true } }
  let deleteVehicleAnswer: Answer = { status: 200, body: { deleted: VEHICLE_ID } }
  let outputBatchAnswer: Answer | undefined
  const outputSignAnswers: Answer[] = []
  const failedOutputFetches = new Map<string, Answer>()
  let heldOutputFetches: Promise<void> | undefined
  const packAnswers: Answer[] = []
  let packAnswer: Answer = { status: 200, body: { vehicleId: VEHICLE_ID, status: 'processing' } }
  const vehicleAnswers: Answer[] = []
  let vehicleAnswer = vehicle()
  // As the function without a provider: no suggestion.
  let prefillAnswer: Answer | 'silent' = {
    status: 200,
    body: { suggestion: null, reason: 'unavailable' },
  }
  let heldPrefill: Promise<Answer> | undefined
  let creditAnswer = credits({ trial: 1 })
  const missingRawObjects = new Set<string>()
  const rawSignAnswers: Answer[] = []
  const rawUploadAnswers: Answer[] = []
  let rawDeleteAnswer: Answer = { status: 200, body: [] }
  let answer: Answer = { status: 200, body: {} }
  let settingsAnswer = settings(false)
  let profileAnswer = profile({ garageName: 'Garage Test' })
  let logoAnswer: Answer = { status: 200, body: { path: LOGO_PATH } }
  let signAnswer: Answer | undefined
  const nextReads: Answer[] = []
  let heldSave: Promise<void> | undefined
  let heldRequest: Promise<Answer> | undefined
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input)
    const path = url.pathname.replace('/auth/v1', '')
    if (/^\/(functions\/v1|rest\/v1\/rpc)\//.test(path)) serverCalls.push(path)
    if (path === '/settings') {
      // The gateway of Supabase refuses a request without the public key.
      const hasKey = new Headers(init?.headers).has('apikey')
      return respond(hasKey ? settingsAnswer : { status: 401, body: {} })
    }
    if (path === '/rest/v1/garage_profiles') {
      const { method = 'GET', body } = init ?? {}
      profileRequests.push({
        method,
        query: url.searchParams,
        body: body ? (JSON.parse(String(body)) as unknown) : undefined,
      })
      if (method === 'PATCH' && heldSave) {
        await heldSave
        return respond({ status: 200, body: [{ id: 'fictitious-profile' }] })
      }
      if (answer === 'offline') return respond(answer)
      return respond((method === 'GET' && nextReads.shift()) || profileAnswer)
    }
    if (path === '/functions/v1/garage-logo') {
      const body = init?.body
      logoRequests.push({
        type: new Headers(init?.headers).get('Content-Type'),
        size: body instanceof Blob ? body.size : -1,
        owner: new Headers(init?.headers).get('X-Garage-Owner'),
      })
      return respond(logoAnswer)
    }
    if (path === '/functions/v1/raw-upload') {
      const headers = new Headers(init?.headers)
      const body = init?.body
      const request = {
        type: headers.get('Content-Type'),
        size: body instanceof Blob ? body.size : -1,
        owner: headers.get('X-Garage-Owner'),
        draftId: headers.get('X-Draft-Id'),
        photoId: headers.get('X-Photo-Id'),
      }
      rawUploadRequests.push(request)
      // As the function: the path comes from the session and the two identifiers.
      return respond(
        rawUploadAnswers.shift() ?? {
          status: 200,
          body: { path: `${USER.id}/${request.draftId}/${request.photoId}` },
        },
      )
    }
    if (path === '/functions/v1/prefill-vehicle') {
      prefillRequests.push({
        owner: new Headers(init?.headers).get('X-Garage-Owner'),
        body: JSON.parse(String(init?.body)) as unknown,
      })
      if (heldPrefill) {
        const held = heldPrefill
        heldPrefill = undefined
        return respond(await held)
      }
      if (prefillAnswer === 'silent') {
        // No answer: only the signal of the browser ends the request, as `fetch` does.
        const signal = init?.signal
        return new Promise<Response>((_, reject) => {
          signal?.addEventListener('abort', () => {
            reject(signal.reason as Error)
          })
        })
      }
      return respond(prefillAnswer)
    }
    if (path === '/functions/v1/generate-vehicle-pack') {
      packRequests.push({
        owner: new Headers(init?.headers).get('X-Garage-Owner'),
        body: JSON.parse(String(init?.body)) as Record<string, unknown>,
      })
      return respond(packAnswers.shift() ?? packAnswer)
    }
    if (path === '/functions/v1/demo-preview') {
      const body = init?.body
      demoRequests.push({
        type: new Headers(init?.headers).get('Content-Type'),
        decor: new Headers(init?.headers).get('X-Demo-Decor'),
        size: body instanceof Blob ? body.size : -1,
      })
      demoCalls.push({
        query: url.search,
        headers: Object.fromEntries(new Headers(init?.headers).entries()),
      })
      // As `fetch`: the signal of the browser ends a request that has no answer yet.
      const signal = init?.signal
      const aborted = new Promise<never>((_, reject) => {
        if (signal?.aborted) reject(signal.reason as Error)
        signal?.addEventListener('abort', () => {
          reject(signal.reason as Error)
        })
      })
      if (heldDemo) await Promise.race([heldDemo, aborted])
      return Promise.race([respond(demoAnswer), aborted])
    }
    if (path === '/functions/v1/offers') {
      offerRequests.push(init?.method ?? 'GET')
      return respond(offerAnswers.shift() ?? offerAnswer)
    }
    if (path === '/functions/v1/checkout') {
      checkoutRequests.push({
        owner: new Headers(init?.headers).get('X-Garage-Owner'),
        body: init?.body ? (JSON.parse(String(init.body)) as unknown) : null,
      })
      return respond(checkoutAnswer)
    }
    if (path === '/functions/v1/billing-portal') {
      portalRequests.push({
        owner: new Headers(init?.headers).get('X-Garage-Owner'),
        body: init?.body ? (JSON.parse(String(init.body)) as unknown) : null,
      })
      return respond(portalAnswer)
    }
    if (path === '/functions/v1/delete-vehicle') {
      deleteVehicleRequests.push(JSON.parse(String(init?.body)) as unknown)
      return respond(deleteVehicleAnswer)
    }
    if (path === '/functions/v1/delete-account') {
      deleteAccountRequests.push({
        owner: new Headers(init?.headers).get('X-Garage-Owner'),
        body: init?.body ?? null,
      })
      return respond(deleteAccountAnswer)
    }
    if (path === '/rest/v1/vehicles') {
      vehicleReads.push(url.searchParams)
      return respond(vehicleAnswers.shift() ?? vehicleAnswer)
    }
    if (path === '/storage/v1/object/sign/showroom-outputs') {
      const batch = JSON.parse(String(init?.body)) as { paths: string[]; expiresIn: unknown }
      outputBatchSigns.push(batch)
      return respond(
        outputBatchAnswer ?? {
          status: 200,
          body: batch.paths.map((object) => ({
            path: object,
            error: null,
            signedURL: `/object/sign/showroom-outputs/${object}?token=list-token`,
          })),
        },
      )
    }
    const outputSigned = /^\/storage\/v1\/object\/sign\/showroom-outputs\/(.+)$/.exec(path)
    if (outputSigned?.[1] && (init?.method ?? 'GET') === 'GET') {
      const object = decodeURIComponent(outputSigned[1])
      outputFetches.push(object)
      if (heldOutputFetches) await heldOutputFetches
      const failure = failedOutputFetches.get(object)
      if (failure) return respond(failure)
      return new Response(outputBytes(object), {
        status: 200,
        headers: { 'Content-Type': 'image/jpeg' },
      })
    }
    if (outputSigned?.[1]) {
      const next = outputSignAnswers.shift()
      const { expiresIn } = JSON.parse(String(init?.body)) as { expiresIn: unknown }
      outputSignRequests.push({ path: decodeURIComponent(outputSigned[1]), expiresIn })
      if (next) return respond(next)
      return respond({
        status: 200,
        body: { signedURL: `/object/sign/showroom-outputs/${outputSigned[1]}?token=output-token` },
      })
    }
    if (path === '/storage/v1/object/raw-uploads' && init?.method === 'DELETE') {
      const { prefixes } = JSON.parse(String(init.body)) as { prefixes: string[] }
      rawDeletes.push(...prefixes)
      return respond(rawDeleteAnswer)
    }
    if (path === '/rest/v1/credit_ledger') {
      ledgerRequests.push({ method: init?.method ?? 'GET', query: url.searchParams })
      return respond(ledgerAnswers.shift() ?? ledgerAnswer)
    }
    if (path === '/rest/v1/subscriptions') {
      subscriptionRequests.push(url.searchParams)
      return respond(subscriptionAnswers.shift() ?? subscriptionAnswer)
    }
    if (path === '/rest/v1/credit_balances') {
      creditRequests.push(url.searchParams)
      return respond(creditAnswer)
    }
    const rawSigned = /^\/storage\/v1\/object\/sign\/raw-uploads\/(.+)$/.exec(path)
    if (rawSigned?.[1]) {
      const object = decodeURIComponent(rawSigned[1])
      const { expiresIn } = JSON.parse(String(init?.body)) as { expiresIn: unknown }
      rawSignRequests.push({ path: object, expiresIn })
      const next = rawSignAnswers.shift()
      if (next) return respond(next)
      // As Storage, for an object that is gone.
      if (missingRawObjects.has(object)) {
        return respond({
          status: 400,
          body: { statusCode: '404', error: 'not_found', message: 'Object not found' },
        })
      }
      return respond({
        status: 200,
        body: { signedURL: `/object/sign/raw-uploads/${rawSigned[1]}?token=raw-token` },
      })
    }
    const signed = /^\/storage\/v1\/object\/sign\/garage-logos\/(.+)$/.exec(path)
    if (signed?.[1]) {
      const { expiresIn } = JSON.parse(String(init?.body)) as { expiresIn: unknown }
      signRequests.push({ path: decodeURIComponent(signed[1]), expiresIn })
      // A new token each time, as the server gives.
      return respond(
        signAnswer ?? {
          status: 200,
          body: {
            signedURL: `/object/sign/garage-logos/${signed[1]}?token=token-${signRequests.length}`,
          },
        },
      )
    }
    if (path === '/logout') {
      if (answer === 'offline') throw new TypeError('Failed to fetch')
      signOuts.push(url.searchParams.get('scope'))
      return new Response(null, { status: 204 })
    }
    requests.push({
      path,
      redirectTo: url.searchParams.get('redirect_to'),
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
    })
    if (heldRequest) {
      const held = heldRequest
      heldRequest = undefined
      return respond(await held)
    }
    return respond(answer)
  })
  return {
    answer: (next: Answer) => {
      answer = next
    },
    /** Whether the Google provider of the project is on, or a broken answer. Off by default. */
    offerGoogle: (next: boolean | Answer = true) => {
      settingsAnswer = typeof next === 'boolean' ? settings(next) : next
    },
    /** The name in the profile, null when it is still to be asked, or another answer. */
    setGarage: (next: string | null | { answer: Answer }) => {
      profileAnswer = typeof next === 'object' && next ? next.answer : profile({ garageName: next })
    },
    /** The whole profile: name, phone and path of the logo. */
    setProfile: (next: Profile) => {
      profileAnswer = profile(next)
    },
    /** The next reads of the profile get these answers, in order, then the profile again. */
    answerReads: (...next: Answer[]) => {
      nextReads.push(...next)
    },
    /** The answer of the function `garage-logo`. By default, it accepts the logo. */
    answerLogo: (next: Answer) => {
      logoAnswer = next
    },
    /** The next uploads of a vehicle photo get these answers, in order, then are accepted. */
    answerRawUploads: (...next: Answer[]) => {
      rawUploadAnswers.push(...next)
    },
    /** The answer of Storage to a deletion of vehicle photos. By default, it deletes them. */
    answerRawDelete: (next: Answer) => {
      rawDeleteAnswer = next
    },
    /** The answer of the server to a read of the credit balances. By default, a trial credit. */
    answerCredits: (next: Answer) => {
      creditAnswer = next
    },
    /** The answer of `prefill-vehicle`; `silent` never answers. By default, no suggestion. */
    answerPrefill: (next: Answer | 'silent') => {
      prefillAnswer = next
    },
    /** The next call of `prefill-vehicle` waits for this answer, until the returned function is called. */
    holdNextPrefill: (late: Answer) => {
      let release = () => {}
      heldPrefill = new Promise((resolve) => {
        release = () => {
          resolve(late)
        }
      })
      return () => {
        release()
      }
    },
    /** Storage no longer holds this object of `raw-uploads`: signing it fails. */
    forgetRawObject: (path: string) => {
      missingRawObjects.add(path)
    },
    /** The answer of Storage to the next signed URL of `raw-uploads`, once. */
    answerNextRawSign: (next: Answer) => {
      rawSignAnswers.push(next)
    },
    /** The answer of `generate-vehicle-pack`. By default, it starts the vehicle `VEHICLE_ID`. */
    answerPack: (next: Answer) => {
      packAnswer = next
    },
    /** The next calls of `generate-vehicle-pack` get these answers, in order, then the usual one. */
    answerNextPacks: (...next: Answer[]) => {
      packAnswers.push(...next)
    },
    /** The answer of `demo-preview`. By default, the signed URL of a preview. */
    answerDemo: (next: Answer) => {
      demoAnswer = next
    },
    /** The calls of `demo-preview` wait, until the function that it returns is called. */
    holdDemo: () => {
      let release = () => {}
      heldDemo = new Promise((resolve) => {
        release = resolve
      })
      return () => {
        heldDemo = undefined
        release()
      }
    },
    /** The answer of `offers`. By default, the fictitious offers. */
    answerOffers: (next: Answer) => {
      offerAnswer = next
    },
    /** The next calls of `offers` get these answers, in order, then the usual one. */
    answerNextOffers: (...next: Answer[]) => {
      offerAnswers.push(...next)
    },
    /** The answer to every read of the ledger. By default, no entry. */
    answerLedger: (next: Answer) => {
      ledgerAnswer = next
    },
    /** The next reads of the ledger get these answers, in order, then the usual one. */
    answerNextLedger: (...next: Answer[]) => {
      ledgerAnswers.push(...next)
    },
    /** The answer of `checkout`. By default, it opens `CHECKOUT_URL`. */
    answerCheckout: (next: Answer) => {
      checkoutAnswer = next
    },
    /** The answer to every read of the subscriptions. By default, none. */
    answerSubscriptions: (next: Answer) => {
      subscriptionAnswer = next
    },
    /** The next reads of the subscriptions get these answers, in order, then the usual one. */
    answerNextSubscriptions: (...next: Answer[]) => {
      subscriptionAnswers.push(...next)
    },
    /** The answer of `billing-portal`. By default, it opens `PORTAL_URL`. */
    answerPortal: (next: Answer) => {
      portalAnswer = next
    },
    /** The answer of `delete-account`. By default, it deletes the account. */
    answerDeleteAccount: (next: Answer) => {
      deleteAccountAnswer = next
    },
    /** The answer of `delete-vehicle`. By default, it deletes `VEHICLE_ID`. */
    answerDeleteVehicle: (next: Answer) => {
      deleteVehicleAnswer = next
    },
    /** The answer to every read of the vehicles. By default, `VEHICLE_ID` is processing. */
    answerVehicle: (next: Answer) => {
      vehicleAnswer = next
    },
    /** The next reads of the vehicles get these answers, in order, then the usual one. */
    answerNextVehicles: (...next: Answer[]) => {
      vehicleAnswers.push(...next)
    },
    /** The answer of Storage to the next signed URLs of `showroom-outputs`, in order, then one each. */
    answerNextOutputSigns: (...next: Answer[]) => {
      outputSignAnswers.push(...next)
    },
    /** The answer of Storage to every batch of signed URLs of `showroom-outputs`. By default, one each. */
    answerOutputBatchSign: (next: Answer) => {
      outputBatchAnswer = next
    },
    /** The fetch of this object of `showroom-outputs` gets this answer. By default, its bytes. */
    failOutputFetch: (path: string, next: Answer) => {
      failedOutputFetches.set(path, next)
    },
    /** The fetches of `showroom-outputs` wait, until the function that it returns is called. */
    holdOutputFetches: () => {
      let release = () => {}
      heldOutputFetches = new Promise((resolve) => {
        release = resolve
      })
      return () => {
        heldOutputFetches = undefined
        release()
      }
    },
    /** The answer of Storage to a signed URL. By default, it gives one. */
    answerSign: (next: Answer) => {
      signAnswer = next
    },
    /** The save of the name waits, until the function that it returns is called. */
    holdNextSave: () => {
      let release = () => {}
      heldSave = new Promise((resolve) => {
        release = resolve
      })
      return () => {
        release()
      }
    },
    /** The next request of the account waits for this answer, until the returned function is called. */
    holdNextRequest: (late: Answer) => {
      let release = () => {}
      heldRequest = new Promise((resolve) => {
        release = () => {
          resolve(late)
        }
      })
      return () => {
        release()
      }
    },
    acceptSignUp: () => {
      answer = { status: 200, body: USER }
    },
    acceptToken: (userId = USER.id) => {
      answer = { status: 200, body: { ...SESSION, user: { ...USER, id: userId } } }
    },
  }
}

/** The key of the client for the address of `vite.config.ts`. */
export const SESSION_KEY = 'sb-project-auth-token'

/** Another tab, or a return from Google, replaces the session without any sign-out. */
export async function replaceSession(server: ReturnType<typeof startAuthServer>, userId: string) {
  const { supabase } = await import('@/lib/supabase')
  server.acceptToken(userId)
  await supabase.auth.signInWithPassword({ email: 'other@example.test', password: 'fictitious' })
  requests.length = 0
}

export function openSession(values: Partial<typeof SESSION> = {}) {
  localStorage.setItem(SESSION_KEY, JSON.stringify({ ...SESSION, ...values }))
}
