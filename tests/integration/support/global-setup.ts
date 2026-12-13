import { Client } from 'pg'
import type { TestProject } from 'vitest/node'

import { type LocalStack, readSupabaseStatus, resolveLocalStack } from './stack'
import { sweepTestData } from './sweep'

declare module 'vitest' {
  interface ProvidedContext {
    stack: LocalStack
  }
}

/** Runs once for the suite. The second sweep also covers a run whose tests or hooks failed. */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const stack = resolveLocalStack(process.env, readSupabaseStatus)
  project.provide('stack', stack)

  const sweep = async () => {
    const db = new Client({ connectionString: stack.dbUrl })
    await db.connect()
    try {
      await sweepTestData(db)
    } finally {
      await db.end()
    }
  }

  await sweep()
  return sweep
}
