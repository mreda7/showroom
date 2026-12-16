// Writes the listing of a vehicle: a model drafts it from the text the user entered, the code checks the
// draft and inserts the price, mileage, year and phone (listing/).

import type { SimulationContext } from './image-provider.ts'
import { checkDraft, insertFacts, type ListingDraft } from './listing/facts.ts'
import { createOpenAiListing } from './listing/openai-writer.ts'
import { buildListingPrompt, type ListingPrompt } from './listing/prompt.ts'
import { ProviderError, type AdCopy, type Specs, type Usage } from './runner.ts'

export interface Facts extends Specs {
  title: string | null
  /** `garage_profiles.phone` of the owner. */
  phone: string | null
  /** From the pre-fill of the draft (`vehicle_prefills`). */
  body_style: string | null
  color: string | null
}

export interface ListingWriter {
  write(input: { facts: Facts; signal: AbortSignal }): Promise<{ adCopy: AdCopy; usage: Usage }>
}

/** Drafts a listing. Its output is untrusted: the writer checks it. */
export interface ListingModel {
  draft(prompt: ListingPrompt, signal: AbortSignal): Promise<{ output: unknown; usage: Usage }>
}

/** One attempt: a refused draft fails it with `invalid_listing`, and the runner retries once. */
export function listingWriter(model: ListingModel): ListingWriter {
  return {
    async write({ facts, signal }) {
      const { output, usage } = await model.draft(buildListingPrompt(facts), signal)
      const draft = checkDraft(output, facts.title)
      if (!draft) throw new ProviderError('invalid_listing')
      return { adCopy: insertFacts(draft, facts), usage }
    },
  }
}

const FAIL = '[simulate:listing-fail]'
const MAX_TITLE = 60

/** A fixed French draft from the title, without the network. The marker makes it fail. */
function simulatedModel({ notes }: SimulationContext): ListingModel {
  return {
    async draft({ user }) {
      if (notes?.includes(FAIL)) throw new ProviderError('simulated_failure')
      const { title } = JSON.parse(user) as { title?: string }
      const draft: ListingDraft = {
        title: title?.slice(0, MAX_TITLE).trim() || 'Véhicule d’occasion',
        hook: 'Un véhicule préparé avec soin, prêt à prendre la route.',
        bullets: ['Véhicule contrôlé par nos soins', 'Disponible rapidement'],
        call_to_action: 'Contactez-nous pour l’essayer.',
      }
      return { output: draft, usage: {} }
    },
  }
}

/** The writer of the local stack and the tests: the same checks and facts, with a fixed draft. */
export function simulatedListing(context: SimulationContext): ListingWriter {
  return listingWriter(simulatedModel(context))
}

const unavailable: ListingWriter = {
  write: () => Promise.reject(new ProviderError('not_configured')),
}

/**
 * The writer of the environment. `VISION_PROVIDER=simulated` is set on the local stack only; unset
 * means OpenAI, and not configured when its key is missing.
 */
export function chooseListingWriter(
  get: (name: string) => string | undefined,
  context: SimulationContext,
): ListingWriter {
  if (get('VISION_PROVIDER') === 'simulated') return simulatedListing(context)
  const key = get('OPENAI_API_KEY')
  return key ? listingWriter(createOpenAiListing(key)) : unavailable
}
