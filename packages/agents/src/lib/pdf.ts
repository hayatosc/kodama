import { getDocumentProxy } from 'unpdf'
import { utf8ByteLength } from '@earendil-works/chord/output'

const SIGNATURE = [0x25, 0x50, 0x44, 0x46, 0x2d]

export function isPdf(bytes: Uint8Array): boolean {
  return SIGNATURE.every((byte, index) => bytes[index] === byte)
}

export async function pdfText(
  bytes: Uint8Array,
  minimumBytes: number,
  signal?: AbortSignal,
): Promise<{ text: string; complete: boolean }> {
  signal?.throwIfAborted()
  const document = await getDocumentProxy(bytes.slice()).catch(() => {
    throw new Error('unreadable_pdf')
  })
  try {
    const parts: string[] = []
    let size = 0
    let number = 1
    for (; number <= document.numPages && size <= minimumBytes; number++) {
      signal?.throwIfAborted()
      const page = await document.getPage(number)
      const { items } = await page.getTextContent()
      page.cleanup()
      const text = items
        .map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : '') : ''))
        .join('')
        .trim()
      if (!text) continue
      const part = `[p. ${number}]\n${text}\n\n`
      parts.push(part)
      size += utf8ByteLength(part)
    }
    return { text: parts.join(''), complete: number > document.numPages }
  } finally {
    await document.loadingTask.destroy()
  }
}
