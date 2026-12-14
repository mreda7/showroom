import { useCallback, useEffect, useState } from 'react'

import { readGarage, type Garage } from '@/lib/garage'
import { supabase } from '@/lib/supabase'

/** After this time, the application opens: the check runs again at the next start. */
const MAX_WAIT_MS = 4_000

async function readInTime(): Promise<Garage> {
  // The client would first try for half a minute to renew a session that has expired.
  if (!navigator.onLine) return 'unreadable'
  let timer: number | undefined
  const timeout = new Promise<Garage>((resolve) => {
    timer = window.setTimeout(() => {
      resolve('unreadable')
    }, MAX_WAIT_MS)
  })
  try {
    return await Promise.race([readGarage(supabase), timeout])
  } catch {
    return 'unreadable'
  } finally {
    window.clearTimeout(timer)
  }
}

/** Checks once for each session whether the garage of this user, when signed in, has a name. */
export function useGarage(userId: string | undefined) {
  const [checked, setChecked] = useState<{ userId: string; garage: Garage }>()

  useEffect(() => {
    if (userId === undefined) return
    let isCurrent = true
    void readInTime().then((garage) => {
      if (isCurrent) setChecked({ userId, garage })
    })
    return () => {
      isCurrent = false
      setChecked(undefined)
    }
  }, [userId])

  /** Does nothing when another account replaced this one during the save. */
  const markNamed = useCallback((owner: string) => {
    setChecked((current) => (current?.userId === owner ? { ...current, garage: 'named' } : current))
  }, [])

  // The next user may have no name yet.
  const garage = checked && checked.userId === userId ? checked.garage : 'checking'
  return { garage, markNamed }
}
