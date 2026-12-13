import { expect } from '@playwright/test'

import { stack } from './stack.ts'

async function callMailbox(path: string, init?: RequestInit): Promise<Response> {
  const response = await fetch(new URL(`/api/v1/${path}`, stack.mailboxUrl), init)
  if (!response.ok) throw new Error(`The local mailbox answers ${response.status}`)
  return response
}

/** Newest first. */
async function findMessages(email: string): Promise<string[]> {
  const query = encodeURIComponent(`to:"${email}"`)
  const { messages } = (await (await callMailbox(`search?query=${query}`)).json()) as {
    messages: { ID: string }[]
  }
  return messages.map(({ ID }) => ID)
}

export async function deleteMessages(email: string): Promise<void> {
  const IDs = await findMessages(email)
  // Without any ID, the mailbox deletes every message.
  if (IDs.length > 0)
    await callMailbox('messages', { method: 'DELETE', body: JSON.stringify({ IDs }) })
}

/**
 * Waits for an email to this address, and returns the link that holds its token. The email is then
 * deleted, so that the next call waits for the next one.
 */
export async function takeEmailLink(email: string): Promise<string> {
  let id: string | undefined
  await expect
    .poll(
      async () => {
        ;[id] = await findMessages(email)
        return id
      },
      { message: 'an email arrives in the local mailbox' },
    )
    .toBeDefined()

  const { HTML } = (await (await callMailbox(`message/${id}`)).json()) as { HTML: string }
  const links = [...HTML.matchAll(/href="([^"]+)"/g)].map(([, href = '']) =>
    href.replaceAll('&amp;', '&'),
  )
  const link = links.find((href) => /[?#&]token(_hash)?=/.test(href))
  if (!link) throw new Error('The email has no link with a token')
  await deleteMessages(email)
  return link
}
