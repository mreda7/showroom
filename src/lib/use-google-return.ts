import { useLayoutEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'

import { explainGoogleReturn } from '@/lib/google'

/** Why the last attempt with Google failed. The address then loses everything that it says. */
export function useGoogleReturn(): string | undefined {
  const location = useLocation()
  const navigate = useNavigate()
  const [message] = useState(() => explainGoogleReturn(location))
  const isReturn = explainGoogleReturn(location) !== undefined

  useLayoutEffect(() => {
    if (isReturn) void navigate({ search: '', hash: '' }, { replace: true })
  }, [isReturn, navigate])

  return message
}
