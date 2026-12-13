import type { Client } from 'pg'

import { dropSampleTable } from '../fixtures/sample-table'

const EMAIL_PREFIX = 'harness-'
const EMAIL_DOMAIN = '@example.test'

export function newTestEmail(): string {
  return `${EMAIL_PREFIX}${crypto.randomUUID()}${EMAIL_DOMAIN}`
}

/** Removes everything the harness may have created, including in a run that was interrupted. */
export async function sweepTestData(db: Client): Promise<void> {
  await dropSampleTable(db)
  await db.query('delete from auth.users where email like $1', [`${EMAIL_PREFIX}%${EMAIL_DOMAIN}`])
}
