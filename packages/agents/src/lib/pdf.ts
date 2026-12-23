import { getDocumentProxy } from 'unpdf'
import { utf8ByteLength } from '@earendil-works/chord/output'
import { deadline } from './deadline.ts'

const SIGNATURE = [0x25, 0x50, 0x44, 0x46, 0x2d]
const READ_MS = 20_000
export const MAX_PDF_PAGES = 1_000
export const MAX_PAGE_CHARACTERS = 200_000

type PdfDocument = Awaited<ReturnType<typeof getDocumentProxy>>

export function isPdf(bytes: Uint8Array): boolean {
  return SIGNATURE.every((byte, index) => bytes[index] === byte)
}

export async function pdfText(
  bytes: Uint8Array,
  minimumBytes: number,
  parent?: AbortSignal,
): Promise<{ text: string; complete: boolean }> {
  using budget = deadline(READ_MS, parent)
  const { signal } = budget
  signal.throwIfAborted()
  const document = await getDocumentProxy(bytes.slice()).catch(() => {
    throw new Error('unreadable_pdf')
  })
  const stop = () => void document.loadingTask.destroy()
  signal.addEventListener('abort', stop, { once: true })
  try {
    return await readPages(document, minimumBytes, signal)
  } catch (error) {
    parent?.throwIfAborted()
    throw signal.aborted ? new Error('pdf_timeout') : error
  } finally {
    signal.removeEventListener('abort', stop)
    await document.loadingTask.destroy()
  }
}

async function readPages(
  document: PdfDocument,
  minimumBytes: number,
  signal: AbortSignal,
): Promise<{ text: string; complete: boolean }> {
  const pages = Math.min(document.numPages, MAX_PDF_PAGES)
  const parts: string[] = []
  let size = 0
  let number = 1
  for (; number <= pages && size <= minimumBytes; number++) {
    await new Promise((resolve) => setTimeout(resolve, 0))
    signal.throwIfAborted()
    const text = await pageText(document, number, signal)
    if (!text) continue
    const part = `[p. ${number}]\n${text}\n\n`
    parts.push(part)
    size += utf8ByteLength(part)
  }
  const complete = number > pages
  if (complete && parts.length > 0 && pages < document.numPages)
    parts.push(`[Pages after ${pages} of ${document.numPages} were not read]\n`)
  return { text: parts.join(''), complete }
}

async function pageText(
  document: PdfDocument,
  number: number,
  signal: AbortSignal,
): Promise<string> {
  const page = await document.getPage(number)
  const reader = page.streamTextContent().getReader()
  let text = ''
  while (text.length <= MAX_PAGE_CHARACTERS) {
    signal.throwIfAborted()
    const { done, value } = await reader.read()
    if (done) {
      page.cleanup()
      return text.trim()
    }
    for (const item of value.items) if ('str' in item) text += item.str + (item.hasEOL ? '\n' : '')
  }
  await reader.cancel(new Error('page_text_limit'))
  page.cleanup()
  return `${text.slice(0, MAX_PAGE_CHARACTERS).trim()}\n[The rest of this page was not read]`
}
