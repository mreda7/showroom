import '@testing-library/jest-dom/vitest'

import { cleanup } from '@testing-library/react'
import { afterEach } from 'vitest'

// Testing Library only cleans up by itself when Vitest globals are enabled.
afterEach(cleanup)
// A few files run without a browser.
afterEach(() => {
  if (typeof localStorage !== 'undefined') localStorage.clear()
})
