// Writes the listing of a vehicle. The real provider comes with BON-246: until then, only the simulated
// provider of the local stack and the tests works.

import type { SimulationContext } from './image-provider.ts'
import { ProviderError, type AdCopy, type Specs, type Usage } from './runner.ts'

export interface Facts extends Specs {
  title: string | null
}

export interface ListingWriter {
  write(input: { facts: Facts; signal: AbortSignal }): Promise<{ adCopy: AdCopy; usage: Usage }>
}

const FAIL = '[simulate:listing-fail]'

/** A fixed listing from the facts. The marker makes it fail. */
export function simulatedListing({ notes }: SimulationContext): ListingWriter {
  return {
    async write({ facts }) {
      if (notes?.includes(FAIL)) throw new ProviderError('simulated_failure')
      const bullets = [
        facts.year === null ? null : `Année ${facts.year}`,
        facts.mileage === null ? null : `${facts.mileage} km`,
        facts.fuel_gearbox,
      ].filter((bullet): bullet is string => bullet !== null)
      return {
        adCopy: {
          title: facts.title ?? 'Véhicule d’occasion',
          hook: 'Un véhicule prêt à prendre la route.',
          bullets,
          call_to_action: 'Contactez-nous pour l’essayer.',
        },
        usage: {},
      }
    },
  }
}

const unavailable: ListingWriter = {
  write: () => Promise.reject(new ProviderError('not_configured')),
}

/** `VISION_PROVIDER=simulated` is set on the local stack only; unset means the real provider. */
export function chooseListingWriter(
  get: (name: string) => string | undefined,
  context: SimulationContext,
): ListingWriter {
  return get('VISION_PROVIDER') === 'simulated' ? simulatedListing(context) : unavailable
}
