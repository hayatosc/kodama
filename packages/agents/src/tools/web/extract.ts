/** Decode bounded web documents and extract inert article/main/body text with HTMLRewriter. @module */
import { decodeHTML, decodeHTMLAttribute } from 'entities'
import { limitText } from './url.ts'

// Canonical WHATWG names after label resolution; `replacement` and `x-user-defined` stay refused.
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

/** Decode BOM, then HTTP charset, then initial HTML metadata, otherwise UTF-8. */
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
  try {
    const decoded = new TextDecoder(charset, { fatal: true, ignoreBOM: false }).decode(bytes)
    if (new TextEncoder().encode(decoded).byteLength > 2 * 1_024 * 1_024)
      throw new Error('response_too_large')
    return { decoded, charset }
  } catch (error) {
    if (error instanceof Error && error.message === 'response_too_large') throw error
    throw new Error('invalid_encoding')
  }
}

/** Raw link targets collected from one page before normalization. */
const HREF_LIMIT = 500

/**
 * Strip executable, navigation and explicitly hidden subtrees before collecting text and the
 * `href` of the links that remain.
 */
export async function extractHtml(html: string, maximum: number, signal: AbortSignal) {
  signal.throwIfAborted()
  const clean = await new HTMLRewriter()
    .on(
      'script,style,noscript,template,form,nav,iframe,object,embed,svg,[hidden],[aria-hidden="true"]',
      {
        element(element) {
          element.remove()
        },
      },
    )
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
  const collected = { title: '', article: '', main: '', body: '' }
  const hrefs: string[] = []
  const rewriter = new HTMLRewriter().on('a[href]', {
    element(element) {
      const href = element.getAttribute('href')
      // lol-html hands out raw source: `&amp;` in an href is still encoded.
      if (href && hrefs.length < HREF_LIMIT) hrefs.push(decodeHTMLAttribute(href))
    },
  })
  for (const key of ['title', 'article', 'main', 'body'] as const) {
    rewriter.on(key, {
      text(chunk) {
        collected[key] += chunk.text
      },
    })
    rewriter.on(
      `${key} p,${key} h1,${key} h2,${key} h3,${key} h4,${key} h5,${key} h6,${key} li,${key} pre,${key} div`,
      {
        element(element) {
          collected[key] += '\n'
          element.onEndTag(() => {
            collected[key] += '\n'
          })
        },
      },
    )
    // `br` is void: lol-html throws when an end-tag handler is attached to it.
    rewriter.on(`${key} br`, {
      element() {
        collected[key] += '\n'
      },
    })
  }
  await rewriter.transform(new Response(clean)).arrayBuffer()
  signal.throwIfAborted()
  // Text chunks are raw source too, and a character reference may span two chunks.
  for (const key of ['title', 'article', 'main', 'body'] as const)
    collected[key] = decodeHTML(collected[key])
  const body = (collected.article.trim() || collected.main.trim() || collected.body.trim()).replace(
    /\n[\t ]*\n(?:[\t ]*\n)+/gu,
    '\n\n',
  )
  if (html.length > 0 && body.length === 0) throw new Error('empty_extraction')
  return {
    title: limitText(collected.title.trim(), 300),
    text: limitText(body, maximum),
    truncated: Array.from(body).length > maximum,
    hrefs,
  }
}
