import type { Client } from 'pg'

import { dropSampleTable } from '../fixtures/sample-table'

const EMAIL_PREFIX = 'harness-'

export function newTestEmail(domain = 'example.test'): string {
  return `${EMAIL_PREFIX}${crypto.randomUUID()}@${domain}`
}

/** Removes everything the harness may have created, including in a run that was interrupted. */
export async function sweepTestData(db: Client): Promise<void> {
  await dropSampleTable(db)
  // Any domain, but only the form of `newTestEmail`: a developer may use this stack too.
  await db.query('delete from auth.users where email ~ $1', [
    `^${EMAIL_PREFIX}[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}@`,
  ])
}
