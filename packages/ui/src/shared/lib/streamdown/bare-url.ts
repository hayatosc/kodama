import { visit } from 'unist-util-visit'
import type { Root } from 'mdast'

const SCHEME = /^(?:https?:\/\/|www\.)/i
const PUNCTUATION =
  /[\u3000-\u3004\u3008-\u3020\u30fb\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65“”‘’…]/u
const JAPANESE = /[\p{scx=Hiragana}\p{scx=Katakana}\p{Script=Han}]/u
const PARTICLE = /^(?:[をにでがはのともへや]|から|まで|より|など)/u
const WORD = /[\da-z]/i
const MARKUP = /[\\`*_~[\]]/g
const MOST_PASSES = 20

/**
 * Japanese goes on right after a URL without a space. It belongs to the URL only where a part of
 * the path begins with it, as in /wiki/日本, and not with a particle, as in example.com/を.
 */
function bareUrlLength(url: string): number {
  let before = ''
  let length = 0
  for (const char of url) {
    if (PUNCTUATION.test(char)) break
    if (
      JAPANESE.test(char) &&
      !JAPANESE.test(before) &&
      (WORD.test(before) || PARTICLE.test(url.slice(length)))
    ) {
      break
    }
    before = char
    length += char.length
  }
  return length
}

function closeOnce(markdown: string, tree: Root): string {
  let closed = ''
  let at = 0
  visit(tree, 'link', (node, index, parent) => {
    const [label] = node.children
    if (label?.type !== 'text') return
    const start = node.position?.start.offset
    const end = node.position?.end.offset
    if (start === undefined || end === undefined) {
      const length = bareUrlLength(label.value)
      const rest = label.value.slice(length)
      if (!SCHEME.test(label.value) || rest === '' || index === undefined) return
      node.url = node.url.slice(0, node.url.length - rest.length)
      label.value = label.value.slice(0, length)
      parent?.children.splice(index + 1, 0, { type: 'text', value: rest })
      return
    }
    const link = markdown.slice(start, end)
    if (!SCHEME.test(link)) return
    const url = link.slice(0, bareUrlLength(link))
    if (url === link) return
    closed += markdown.slice(at, start)
    closed += /^www/i.test(url)
      ? `[${url.replace(MARKUP, String.raw`\$&`)}](<http://${url}>)`
      : `<${url}>`
    at = start + url.length
  })
  return closed + markdown.slice(at)
}

/**
 * Parses again after closing, as a URL may have taken in marks and other URLs after it. A link that
 * was found in plain text has no position, and took in nothing but text.
 */
export function parseBareUrls(
  markdown: string,
  parse: (markdown: string) => Root,
): { markdown: string; tree: Root } {
  let tree = parse(markdown)
  for (let pass = 0; pass < MOST_PASSES; pass += 1) {
    const closed = closeOnce(markdown, tree)
    if (closed === markdown) break
    markdown = closed
    tree = parse(markdown)
  }
  return { markdown, tree }
}
