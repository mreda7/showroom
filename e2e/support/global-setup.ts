import { waitForEmailTemplates } from '../../tests/integration/support/email-templates.ts'
import { stack } from '../acceptance/support/stack.ts'

/** Runs once, before the tests. */
export default async function setup(): Promise<void> {
  await waitForEmailTemplates(stack)
}
