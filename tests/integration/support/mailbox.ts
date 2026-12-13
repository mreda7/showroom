import { inject, vi } from 'vitest'

async function callMailbox<T>(path: string, init?: RequestInit): Promise<T> {
  const { mailboxUrl } = inject('stack')
  if (!mailboxUrl) throw new Error('The local mailbox is not running: run `pnpm db:start`')
  const response = await fetch(new URL(`/api/v1/${path}`, mailboxUrl), init)
  if (!response.ok) throw new Error(`The local mailbox answers ${response.status}`)
  const text = await response.text()
  return (text.startsWith('{') ? JSON.parse(text) : {}) as T
}

async function findMessages(email: string): Promise<string[]> {
  const query = encodeURIComponent(`to:"${email}"`)
  const { messages } = await callMailbox<{ messages: { ID: string }[] }>(`search?query=${query}`)
  return messages.map(({ ID }) => ID)
}

export async function deleteMessages(email: string): Promise<void> {
  const IDs = await findMessages(email)
  // Without any ID, the mailbox deletes every message.
  if (IDs.length > 0)
    await callMailbox('messages', { method: 'DELETE', body: JSON.stringify({ IDs }) })
}

/** Waits for an email to this address, then deletes it, so that the next call waits for the next. */
export async function takeMessage(email: string): Promise<{ subject: string; html: string }> {
  const id = await vi.waitFor(
    async () => {
      const [newest] = await findMessages(email)
      if (!newest) throw new Error('No email arrived in the local mailbox')
      return newest
    },
    { timeout: 5000, interval: 100 },
  )
  const { Subject, HTML } = await callMailbox<{ Subject: string; HTML: string }>(`message/${id}`)
  await deleteMessages(email)
  return { subject: Subject, html: HTML }
}
