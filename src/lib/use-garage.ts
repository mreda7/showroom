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

/** Checks once for each session whether the garage has a name. */
export function useGarage(isSignedIn: boolean) {
  const [garage, setGarage] = useState<Garage | 'checking'>('checking')

  useEffect(() => {
    if (!isSignedIn) return
    let isCurrent = true
    void readInTime().then((answer) => {
      if (isCurrent) setGarage(answer)
    })
    return () => {
      isCurrent = false
      // The next user may have no name yet.
      setGarage('checking')
    }
  }, [isSignedIn])

  const markNamed = useCallback(() => {
    setGarage('named')
  }, [])

  return { garage, markNamed }
}
