import { Client } from 'pg'
import type { TestProject } from 'vitest/node'

import { waitForEmailTemplates } from './email-templates'
import { type LocalStack, readSupabaseStatus, resolveLocalStack } from './stack'
import { sweepTestData } from './sweep'

declare module 'vitest' {
  interface ProvidedContext {
    stack: LocalStack
  }
}

/** Any number, the same for every run. */
const RUN_LOCK = 20261213

/** Runs once for the suite. The second sweep also covers a run whose tests or hooks failed. */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const stack = resolveLocalStack(process.env, readSupabaseStatus)
  project.provide('stack', stack)

  // Held until the end of the run: the sweep of another run would delete the data of this one.
  const db = new Client({ connectionString: stack.dbUrl })
  await db.connect()
  const finish = async () => {
    try {
      await sweepTestData(db)
    } finally {
      await db.end()
    }
  }

  try {
    const { rows } = await db.query<{ locked: boolean }>(
      'select pg_try_advisory_lock($1) as locked',
      [RUN_LOCK],
    )
    if (!rows[0]?.locked) throw new Error('Another integration run is using the local stack.')
    await sweepTestData(db)
    await waitForEmailTemplates(stack)
  } catch (error) {
    await db.end()
    throw error
  }
  return finish
}
