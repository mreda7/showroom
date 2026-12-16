import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'

import { CopyListing } from '@/components/copy-listing'
import { reportError } from '@/lib/monitoring'

vi.mock(import('@/lib/monitoring'), async (original) => ({
  ...(await original()),
  reportError: vi.fn(),
}))

const AD_COPY = {
  title: 'Peugeot 308',
  hook: 'Une compacte sobre.',
  bullets: ['Première main', 'Carnet à jour'],
  callToAction: 'Appelez-nous.',
}
const TEXT =
  'Peugeot 308\n\nUne compacte sobre.\n\n- Première main\n- Carnet à jour\n\nAppelez-nous.'
const HINT = 'Sélectionnez le texte puis copiez-le.'

/** The clipboard of the browser, or none. */
function setClipboard(clipboard: Partial<Clipboard> | undefined) {
  Object.defineProperty(navigator, 'clipboard', { value: clipboard, configurable: true })
}

afterEach(() => {
  setClipboard(undefined)
  vi.mocked(reportError).mockClear()
})

const copy = () => screen.getByRole('button', { name: "Copier l'annonce" })

test('the listing is copied as plain text and the copy is announced', async () => {
  const writeText = vi.fn(() => Promise.resolve())
  setClipboard({ writeText })
  render(<CopyListing adCopy={AD_COPY} />)
  expect(screen.getByRole('status')).toHaveTextContent('')

  fireEvent.click(copy())

  expect(await screen.findByText('Annonce copiée')).toBeVisible()
  expect(screen.getByRole('status')).toHaveTextContent('Annonce copiée')
  expect(writeText).toHaveBeenCalledWith(TEXT)
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
})

/** The text is shown, already selected, to be copied by hand. */
async function expectSelectableText() {
  const box = await screen.findByRole<HTMLTextAreaElement>('textbox', {
    name: "Texte de l'annonce",
  })
  expect(box).toHaveValue(TEXT)
  expect(box).toHaveAttribute('readonly')
  expect(box).toHaveFocus()
  expect(box.selectionStart).toBe(0)
  expect(box.selectionEnd).toBe(TEXT.length)
  expect(screen.getByText(HINT)).toBeVisible()
  expect(screen.queryByText('Annonce copiée')).not.toBeInTheDocument()
}

test('a refused copy shows the text, selected, to copy by hand', async () => {
  setClipboard({
    writeText: vi.fn(() => Promise.reject(new DOMException('Denied', 'NotAllowedError'))),
  })
  render(<CopyListing adCopy={AD_COPY} />)

  fireEvent.click(copy())

  await expectSelectableText()
})

test('without a clipboard, the text is shown, selected, to copy by hand', async () => {
  setClipboard(undefined)
  render(<CopyListing adCopy={AD_COPY} />)

  fireEvent.click(copy())

  await expectSelectableText()
})

test('the listing never reaches monitoring', async () => {
  setClipboard({ writeText: vi.fn(() => Promise.reject(new Error(TEXT))) })
  render(<CopyListing adCopy={AD_COPY} />)

  fireEvent.click(copy())

  await screen.findByRole('textbox')
  expect(reportError).not.toHaveBeenCalled()
})
