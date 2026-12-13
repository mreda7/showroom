import { useEffect, useState } from 'react'

/** Seconds until the end of a delay. Reads the clock: a phone may stop the timers in between. */
export function useSecondsLeft(startedAt: number | undefined, delay: number): number {
  const [now, setNow] = useState(() => Date.now())
  const left =
    startedAt === undefined
      ? 0
      : Math.min(delay, Math.max(0, Math.ceil(delay - (now - startedAt) / 1000)))
  const isRunning = left > 0

  useEffect(() => {
    if (!isRunning) return
    const timer = setInterval(() => {
      setNow(Date.now())
    }, 1000)
    return () => {
      clearInterval(timer)
    }
  }, [isRunning])

  return left
}
