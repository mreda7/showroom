import { logOut } from '@/lib/account'
import { SESSION_KEY, supabase } from '@/lib/supabase'

/** Present from the use of a recovery link until the password is changed or the user signs out. */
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

/** Signs this browser out. The session provider then changes the page. */
export async function closeSession(): Promise<void> {
  // Without network, the client would first try for half a minute to renew a session that expired.
  if (!navigator.onLine) withStorage((storage) => storage.removeItem(SESSION_KEY))
  await logOut(supabase)
}

export const isRecovering = () => Boolean(withStorage((storage) => storage.getItem(RECOVERY_KEY)))

export const startRecovery = () => {
  withStorage((storage) => {
    storage.setItem(RECOVERY_KEY, 'true')
  })
}

export const endRecovery = () => {
  withStorage((storage) => {
    storage.removeItem(RECOVERY_KEY)
  })
}
