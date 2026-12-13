import { render, screen } from '@testing-library/react'
import { expect, test } from 'vitest'

import App from '@/App'

test('shows the application name and one button', () => {
  render(<App />)

  expect(screen.getByRole('heading', { level: 1, name: 'ShowroomFlash' })).toBeVisible()
  expect(screen.getAllByRole('button')).toHaveLength(1)
})
