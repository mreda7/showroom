import { waitForEmailTemplates } from '../../tests/integration/support/email-templates.ts'
import { stack } from '../acceptance/support/stack.ts'
import { configureVehiclePackWorker } from './vehicle-pack-worker.ts'

/** Runs once, before the tests. */
export default async function setup(): Promise<void> {
  await waitForEmailTemplates(stack)
  await configureVehiclePackWorker(stack.dbUrl)
}
