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
 * While it is `null`, each document shows only that it is not published. Filling it publishes the
 * three texts, so a human reads them first. Everything here is public.
 */
export const PUBLISHER: Publisher | null = null
