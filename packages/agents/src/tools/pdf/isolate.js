import { getDocument } from './pdfjs.js'

export default {
  async fetch(request) {
    const query = new URL(request.url).searchParams
    const limits = {
      bytes: Number(query.get('bytes')),
      pages: Number(query.get('pages')),
      characters: Number(query.get('characters')),
    }
    const task = getDocument({
      data: new Uint8Array(await request.arrayBuffer()),
      useSystemFonts: true,
      useWasm: false,
    })
    const stop = () => void task.destroy()
    request.signal.addEventListener('abort', stop, { once: true })
    try {
      const document = await task.promise.catch(() => undefined)
      if (!document) return new Response(null, { status: 422 })
      return Response.json(await readPages(document, limits, request.signal))
    } finally {
      request.signal.removeEventListener('abort', stop)
      await task.destroy()
    }
  },
}

async function readPages(document, limits, signal) {
  const pages = Math.min(document.numPages, limits.pages)
  const encoder = new TextEncoder()
  const parts = []
  let size = 0
  let number = 1
  for (; number <= pages && size <= limits.bytes; number++) {
    await new Promise((resolve) => setTimeout(resolve, 0))
    signal.throwIfAborted()
    const text = await pageText(document, number, limits.characters, signal)
    if (!text) continue
    const part = `[p. ${number}]\n${text}\n\n`
    parts.push(part)
    size += encoder.encode(part).byteLength
  }
  const complete = number > pages
  if (complete && parts.length > 0 && pages < document.numPages)
    parts.push(`[Pages after ${pages} of ${document.numPages} were not read]\n`)
  return { text: parts.join(''), complete }
}

async function pageText(document, number, characters, signal) {
  const page = await document.getPage(number)
  const reader = page.streamTextContent().getReader()
  let text = ''
  while (text.length <= characters) {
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
  return `${text.slice(0, characters).trim()}\n[The rest of this page was not read]`
}
