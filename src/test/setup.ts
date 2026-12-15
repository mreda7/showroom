import '@testing-library/jest-dom/vitest'

import { cleanup } from '@testing-library/react'
import { afterEach } from 'vitest'

// No test reaches a network: without `startAuthServer`, the browser is offline.
if (typeof window !== 'undefined') {
  globalThis.fetch = () => Promise.reject(new TypeError('Failed to fetch'))
}

// Testing Library only cleans up by itself when Vitest globals are enabled.
afterEach(cleanup)
// A few files run without a browser.
afterEach(() => {
  if (typeof localStorage !== 'undefined') localStorage.clear()
  if (typeof sessionStorage !== 'undefined') sessionStorage.clear()
})
