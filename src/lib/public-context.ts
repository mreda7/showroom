import { useOutletContext } from 'react-router'

/** The last email asked for. In memory only: the address never goes in the URL nor the history. */
export interface PendingEmail {
  /** Missing after a reload: the page asks for it. */
  address?: string
  /** When the last request ended, in milliseconds. */
  requestedAt?: number
}

export interface PublicContext {
  pendingEmail: PendingEmail
  setPendingEmail: (email: PendingEmail) => void
  /** Once the server answered. */
  isGoogleOffered: boolean
}

/** For the pages inside `PublicLayout`. */
export const usePublicContext = () => useOutletContext<PublicContext>()
