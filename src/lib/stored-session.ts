import { logOut } from '@/lib/account'
import { SESSION_KEY, supabase } from '@/lib/supabase'

/**
 * Holds the id of the user from the use of a recovery link until the password is changed or the user
 * signs out. It says nothing about another account that replaces the session.
 */
const RECOVERY_KEY = 'unfinished-recovery'

/** A browser may forbid the storage: the client then keeps the session in memory. */
function withStorage<T>(action: (storage: Storage) => T): T | undefined {
  try {
    return action(localStorage)
  } catch {
    return undefined
  }
}

/** Also true for a session that the client could not renew yet, without network. */
export const hasStoredSession = () =>
  Boolean(withStorage((storage) => storage.getItem(SESSION_KEY)))

/** The truth for every tab: the messages of the client arrive later. */
export function readStoredUserId(): string | undefined {
  return withStorage((storage) => {
    const session = JSON.parse(storage.getItem(SESSION_KEY) ?? 'null') as {
      user?: { id?: string }
    } | null
    return session?.user?.id
  })
}

/** The client renews a session that ends within this time before it does anything else. */
const RENEWAL_MARGIN_MS = 90_000

const needsRenewal = (session: string) => {
  const { expires_at: expiresAt = 0 } = JSON.parse(session) as { expires_at?: number }
  return expiresAt * 1000 - Date.now() < RENEWAL_MARGIN_MS
}

/**
 * Signs this browser out. `SessionProvider` then changes the page, here and in the other tabs.
 *
 * With a bad network, the client first tries for half a minute to renew an old session. So this one
 * is only forgotten: the client drops the answer of a renewal when the storage changed meanwhile.
 */
export async function closeSession(): Promise<void> {
  const isForgotten = withStorage((storage) => {
    const session = storage.getItem(SESSION_KEY)
    if (!session || !needsRenewal(session)) return false
    storage.removeItem(SESSION_KEY)
    return true
  })
  if (!isForgotten) return logOut(supabase)
  // The browser only tells the other tabs.
  window.dispatchEvent(new StorageEvent('storage', { key: SESSION_KEY, newValue: null }))
}

/** Calls back when the stored session disappears, in this tab or another one. */
export function onSessionForgotten(callback: () => void): () => void {
  const listener = ({ key, newValue }: StorageEvent) => {
    if (key === SESSION_KEY && newValue === null) callback()
  }
  window.addEventListener('storage', listener)
  return () => {
    window.removeEventListener('storage', listener)
  }
}

/** Only when the browser forbids the storage. Otherwise the other tabs could not end a recovery. */
let recoveringInMemory: string | undefined

export const isRecovering = (userId: string | undefined) =>
  userId !== undefined &&
  userId === (recoveringInMemory ?? withStorage((storage) => storage.getItem(RECOVERY_KEY)))

export const startRecovery = (userId: string) => {
  const isStored = withStorage((storage) => {
    storage.setItem(RECOVERY_KEY, userId)
    return true
  })
  recoveringInMemory = isStored ? undefined : userId
}

export const endRecovery = () => {
  recoveringInMemory = undefined
  withStorage((storage) => {
    storage.removeItem(RECOVERY_KEY)
  })
}
