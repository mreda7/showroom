import { readSupabaseStatus, resolveLocalStack } from '../../../tests/integration/support/stack.ts'

function resolveStackWithMailbox() {
  const { mailboxUrl, ...stack } = resolveLocalStack(process.env, readSupabaseStatus)
  if (!mailboxUrl) {
    throw new Error('The local mailbox is not running: run `pnpm db:start` without excluding it')
  }
  return { ...stack, mailboxUrl }
}

/** Read once per process. It holds the secret key: never pass it to a page or to the build. */
export const stack = resolveStackWithMailbox()
