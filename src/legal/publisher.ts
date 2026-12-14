/** The facts about the publisher that only a human knows. The three documents show them. */
export interface Publisher {
  /** Company name, or first and last name of a sole trader. */
  name: string
  status: { kind: 'company'; form: string; capital: string } | { kind: 'sole trader' }
  /** Registered office, or business address of a sole trader. */
  address: string
  /** Such as `RCS Paris 123 456 789`, or `RNE 123 456 789` for an activity outside the RCS. */
  registration: string
  /** `null` when no VAT number applies. */
  vatNumber: string | null
  /** Also receives the requests about personal data: someone must read it. */
  email: string
  phone: string
  /** Publication director: a person, usually the legal representative. */
  director: string
  /** The legal notice must show it, and Vercel's legal pages do not give it (2026-12-14). */
  hostPhone: string | null
}

/**
 * The real facts. While it is `null`, each document of production shows only that it is not published.
 * Filling it publishes the three texts, so a human reads them first. Everything here is public.
 */
function readRealPublisher(): Publisher | null {
  return null
}

/** Shows the texts outside production. The domain and the phone numbers are reserved for fiction. */
const FICTITIOUS: Publisher = {
  name: 'Société Fictive (exemple)',
  status: { kind: 'company', form: 'SAS', capital: '1 000 €' },
  address: '1 rue de l’Exemple, 75000 Paris',
  registration: 'RCS Paris 000 000 000',
  vatNumber: 'FR00 000000000',
  email: 'contact@exemple.test',
  phone: '01 99 00 00 00',
  director: 'Camille Exemple',
  hostPhone: '01 99 00 00 01',
}

/** A deployed build fails when `VITE_APP_ENV` is not its environment (`tooling/environments.ts`). */
export const PUBLISHER: Publisher | null =
  readRealPublisher() ?? (import.meta.env.VITE_APP_ENV === 'production' ? null : FICTITIOUS)
