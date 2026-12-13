import type { Answer, Refusal } from '@/lib/account'
import { reportError } from '@/lib/monitoring'

export const INVALID_EMAIL = 'Saisissez une adresse email valide.'
const UNEXPECTED = 'Une erreur est survenue. Réessayez.'

/** An invalid link has its own screen. */
const MESSAGES: Record<Refusal, string> = {
  disposable_email:
    'Cette adresse email n’est pas acceptée. Utilisez une adresse email permanente.',
  invalid_email: INVALID_EMAIL,
  weak_password: 'Choisissez un mot de passe plus difficile à deviner.',
  same_password: 'Choisissez un mot de passe différent de l’ancien.',
  login_refused:
    'Connexion refusée. Vérifiez votre email et votre mot de passe, et que votre adresse a bien été confirmée.',
  invalid_link: UNEXPECTED,
  rate_limit: 'Trop de tentatives. Patientez quelques minutes, puis réessayez.',
  network: 'Connexion impossible. Vérifiez votre réseau, puis réessayez.',
  unexpected: UNEXPECTED,
}

/** The message of a refusal, or nothing. Only an unexpected answer is reported. */
export function explain({ result, detail }: Answer): string | undefined {
  if (result === 'accepted') return undefined
  if (result === 'unexpected') reportError(new Error(`Unexpected auth answer: ${detail}`))
  return MESSAGES[result]
}
