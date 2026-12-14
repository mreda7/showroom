import { afterEach, beforeEach, expect, test, vi } from 'vitest'

beforeEach(() => {
  vi.resetModules()
})

afterEach(() => {
  vi.unstubAllEnvs()
})

async function readPublisher(environment: string) {
  vi.stubEnv('VITE_APP_ENV', environment)
  return (await import('@/legal/publisher')).PUBLISHER
}

test.each(['', 'local', 'preview'])(
  'the environment "%s" shows a fictitious publisher',
  async (name) => {
    expect((await readPublisher(name))?.name).toBe('Société Fictive (exemple)')
  },
)

test('production never shows the fictitious publisher', async () => {
  expect(JSON.stringify(await readPublisher('production'))).not.toContain('exemple')
})
