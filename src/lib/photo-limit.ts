import type { SupabaseClient } from '@supabase/supabase-js'
import { useEffect, useState } from 'react'

import { supabase } from '@/lib/supabase'

export type PhotoLimit = 4 | 6

/** Until the credits are read: never more photos than the server would accept. */
export const UNKNOWN_LIMIT: PhotoLimit = 4

interface Balance {
  balance: number
  subscription: number
  trial: number
  purchase: number
}

/**
 * The number of photos of a vehicle that the credits of the signed-in user allow. Row level security
 * picks the row; no row is a balance of 0. Every offer still open gives 6 photos: only a trial
 * credit, alone, gives 4.
 */
export async function readPhotoLimit(
  client: SupabaseClient,
): Promise<{ limit: PhotoLimit; balance: number } | 'unreadable'> {
  try {
    // No retry: the page reads again when the network is back.
    const { data, error } = await client
      .from('credit_balances')
      .select('balance,subscription,trial,purchase')
      .retry(false)
      .overrideTypes<Balance[], { merge: false }>()
    if (error) return 'unreadable'
    const row = data[0]
    if (!row) return { limit: 6, balance: 0 }
    const isTrialOnly = row.trial > 0 && row.subscription <= 0 && row.purchase <= 0
    return { limit: isTrialOnly ? 4 : 6, balance: row.balance }
  } catch {
    return 'unreadable'
  }
}

/** The limit of this user: `UNKNOWN_LIMIT` until a read succeeds, read again when the network is back. */
export function usePhotoLimit(): PhotoLimit {
  const [limit, setLimit] = useState<PhotoLimit>()

  useEffect(() => {
    let isCurrent = true
    let isRead = false
    const read = () => {
      // The client would first try for half a minute to renew a session that has expired.
      if (isRead || !navigator.onLine) return
      void readPhotoLimit(supabase).then((answer) => {
        if (!isCurrent || answer === 'unreadable') return
        isRead = true
        setLimit(answer.limit)
      })
    }
    read()
    window.addEventListener('online', read)
    return () => {
      isCurrent = false
      window.removeEventListener('online', read)
    }
  }, [])

  return limit ?? UNKNOWN_LIMIT
}
