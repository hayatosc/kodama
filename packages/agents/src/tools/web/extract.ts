import { decodeHTML, decodeHTMLAttribute } from 'entities'
import { boundedText, limitText } from './url.ts'

const encodings = new Set([
  'utf-8',
  'utf-16le',
  'utf-16be',
  'windows-1252',
  'shift_jis',
  'euc-jp',
  'iso-2022-jp',
  'gbk',
  'gb18030',
  'big5',
  'euc-kr',
])

function supportedEncoding(label: string): boolean {
  try {
    return encodings.has(new TextDecoder(label).encoding)
  } catch {
    return false
  }
}

const REPLACEMENT_CHARACTER = '\uFFFD'
const MAX_UNREADABLE_RATIO = 0.01

export function decodeDocument(bytes: Uint8Array, contentType: string, html: boolean) {
  const bom =
    bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
      ? 'utf-8'
      : bytes[0] === 0xff && bytes[1] === 0xfe
        ? 'utf-16le'
        : bytes[0] === 0xfe && bytes[1] === 0xff
          ? 'utf-16be'
          : undefined
  const header = /charset\s*=\s*["']?([^\s;"']+)/iu.exec(contentType)?.[1]
  const prefix = new TextDecoder().decode(bytes.slice(0, 1_024))
  const meta = html ? /<meta\b[^>]*charset\s*=\s*["']?([^\s;"'/>]+)/iu.exec(prefix)?.[1] : undefined
  const charset = (bom ?? header ?? meta ?? 'utf-8').toLowerCase()
  if (!supportedEncoding(charset)) throw new Error('unsupported_charset')
  const decoded = new TextDecoder(charset, { fatal: false, ignoreBOM: false }).decode(bytes)
  const unreadable = decoded.split(REPLACEMENT_CHARACTER).length - 1
  if (unreadable > decoded.length * MAX_UNREADABLE_RATIO) throw new Error('invalid_encoding')
  if (new TextEncoder().encode(decoded).byteLength > 2 * 1_024 * 1_024)
    throw new Error('response_too_large')
  return { decoded, charset }
}

const HREF_LIMIT = 500
const BLOCKS = 'p,h1,h2,h3,h4,h5,h6,li,pre,div,dt,dd,blockquote,figcaption,caption,summary'.split(
  ',',
)
const CELL_LINE_LIMIT = 300

/** Collects text with one line per table row. Pages may omit the end tags of cells and rows. */
function pageText() {
  let text = ''
  let lineOpen = false
  let tables = 0
  let cell: string | undefined
  let cells = 0
  const write = (value: string) => {
    if (!value) return
    text += value
    lineOpen = !value.endsWith('\n')
  }
  const endLine = () => {
    if (lineOpen) write('\n')
  }
  const add = (value: string) => {
    if (cell !== undefined) cell += value
    else if (tables === 0 || value.trim()) write(value)
  }
  const endCell = () => {
    if (cell === undefined) return
    const line = cell.replace(/\s+/gu, ' ').trim()
    if (line.length > CELL_LINE_LIMIT) {
      endLine()
      write(`${cell.trim()}\n`)
      cells = 0
    } else {
      write(`${cells > 0 ? ' | ' : ''}${line}`)
      cells++
    }
    cell = undefined
  }
  const endRow = () => {
    endCell()
    endLine()
    cells = 0
  }
  return {
    add,
    endCell,
    endRow,
    startCell() {
      endCell()
      cell = ''
    },
    startTable() {
      const outer = cell
      cell = undefined
      if (outer?.trim()) write(outer)
      endRow()
      tables++
    },
    endTable() {
      endRow()
      tables = Math.max(0, tables - 1)
      if (tables > 0) cell = ''
    },
    read() {
      endCell()
      return decodeHTML(text)
    },
  }
}

export async function extractHtml(html: string, maximum: number, signal: AbortSignal) {
  signal.throwIfAborted()
  const clean = await new HTMLRewriter()
    .on(
      'script,style,noscript,template,form,nav,[role="navigation"],iframe,object,embed,svg,[hidden],[aria-hidden="true"]',
      {
        element(element) {
          element.remove()
        },
      },
    )
    .on('a[hreflang]', {
      element(element) {
        element.setInnerContent('')
      },
    })
    .on('[style]', {
      element(element) {
        if (
          /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse))(?:\s*!important)?\s*(?:;|$)/iu.test(
            element.getAttribute('style') ?? '',
          )
        )
          element.remove()
      },
    })
    .transform(new Response(html))
    .text()
  signal.throwIfAborted()
  const collected = { title: pageText(), article: pageText(), main: pageText(), body: pageText() }
  const hrefs: string[] = []
  const rewriter = new HTMLRewriter().on('a[href]', {
    element(element) {
      const href = element.getAttribute('href')
      if (href && hrefs.length < HREF_LIMIT) hrefs.push(decodeHTMLAttribute(href))
    },
  })
  for (const key of ['title', 'article', 'main', 'body'] as const) {
    const page = collected[key]
    const within = (tags: string[]) => tags.map((tag) => `${key} ${tag}`).join(',')
    rewriter
      .on(key, {
        text(chunk) {
          page.add(chunk.text)
        },
      })
      .on(within(BLOCKS), {
        element(element) {
          page.add('\n')
          element.onEndTag(() => page.add('\n'))
        },
      })
      .on(`${key} br`, {
        element() {
          page.add('\n')
        },
      })
      .on(`${key} table`, {
        element(element) {
          page.startTable()
          element.onEndTag(() => page.endTable())
        },
      })
      .on(`${key} tr`, {
        element(element) {
          page.endRow()
          element.onEndTag(() => page.endRow())
        },
      })
      .on(within(['td', 'th']), {
        element(element) {
          page.startCell()
          element.onEndTag(() => page.endCell())
        },
      })
  }
  await rewriter.transform(new Response(clean)).arrayBuffer()
  signal.throwIfAborted()
  const body = (
    collected.article.read().trim() ||
    collected.main.read().trim() ||
    collected.body.read().trim()
  ).replace(/\n[\t ]*\n(?:[\t ]*\n)+/gu, '\n\n')
  if (html.length > 0 && body.length === 0) throw new Error('empty_extraction')
  return {
    title: limitText(collected.title.read().trim(), 300),
    ...boundedText(body, maximum),
    hrefs,
  }
}
