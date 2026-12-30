import { decodeNamedCharacterReference } from 'decode-named-character-reference'
import { harden } from 'rehype-harden'
import rehypeRaw from 'rehype-raw'
import rehypeSanitize, { defaultSchema, type Options as Schema } from 'rehype-sanitize'
import remarkCjkFriendly from 'remark-cjk-friendly'
import remarkCjkStrikethrough from 'remark-cjk-friendly-gfm-strikethrough'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import remarkRehype from 'remark-rehype'
import { unified, type Plugin } from 'unified'
import { visit } from 'unist-util-visit'
import { parseBareUrls } from './bare-url.js'
import { textOf } from './hast.js'
import type { Element, ElementContent, Root } from 'hast'
import type { Root as MarkdownRoot } from 'mdast'

const CLOBBER_PREFIX = 'user-content-'
const ID_ATTRIBUTE = /\sid\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi
const CHARACTER_REFERENCE = /&(?:#(\d+)|#x([\da-f]+)|([a-z][\da-z]*));/gi

const schema: Schema = {
  ...defaultSchema,
  protocols: {
    ...defaultSchema.protocols,
    href: [...(defaultSchema.protocols?.['href'] ?? []), 'tel', 'streamdown'],
    src: [...(defaultSchema.protocols?.['src'] ?? []), 'streamdown'],
  },
  attributes: {
    ...defaultSchema.attributes,
    code: [...(defaultSchema.attributes?.['code'] ?? []), 'metastring'],
  },
}

function remarkCodeMeta() {
  return (tree: MarkdownRoot) => {
    visit(tree, 'code', (node) => {
      if (!node.meta) return
      node.data = {
        ...node.data,
        hProperties: { ...node.data?.hProperties, metastring: node.meta },
      }
    })
  }
}

const rehypeFootnoteTargets: Plugin<[], Root> = () => (tree, file) => {
  const footer = tree.children.at(-1)
  if (footer?.type !== 'element' || !('dataFootnotes' in footer.properties)) return
  const rawIds = htmlIds(String(file))
  function noteId(id: string): string {
    while (rawIds.has(id)) id = `note-${id}`
    return id
  }
  visit(tree, 'element', ({ properties }) => {
    const id = properties['id']
    if (typeof id === 'string') properties['id'] = noteId(id)
    const description = properties['ariaDescribedBy']
    if (Array.isArray(description))
      properties['ariaDescribedBy'] = description.map(String).map(noteId)
    const href = properties['href']
    if (
      typeof href === 'string' &&
      ('dataFootnoteRef' in properties || 'dataFootnoteBackref' in properties)
    ) {
      properties['href'] = `#${encodeURIComponent(noteId(href.slice(1)))}`
    }
  })
}

function rehypeFragmentTargets() {
  return (tree: Root) => {
    visit(tree, 'element', (node) => {
      if (
        node.tagName === 'a' &&
        typeof node.properties['id'] === 'string' &&
        node.properties['href'] === undefined
      ) {
        node.tagName = 'span'
      }
    })
  }
}

const TASK_TEXT_END = new Set(['ul', 'ol', 'p', 'div', 'pre', 'blockquote', 'table'])

function isCheckbox(node: ElementContent): boolean {
  return (
    node.type === 'element' && node.tagName === 'input' && node.properties['type'] === 'checkbox'
  )
}

function hasText(node: ElementContent): boolean {
  if (node.type === 'text') return node.value.trim() !== ''
  return node.type === 'element' && (node.tagName === 'img' || node.children.some(hasText))
}

function rehypeAccessibleText() {
  return (tree: Root) => {
    visit(tree, 'element', (node, index, parent) => {
      if (/^h[1-6]$/.test(node.tagName) && !node.children.some(hasText)) {
        if (parent === undefined || index === undefined) return
        parent.children.splice(index, 1)
        return index
      }
      if (node.tagName === 'label') return
      const start = node.children.findIndex(isCheckbox)
      if (start < 0) return
      const after = node.children.findIndex(
        (child, i) => i > start && child.type === 'element' && TASK_TEXT_END.has(child.tagName),
      )
      const end = after < 0 ? node.children.length : after
      const label: Element = {
        type: 'element',
        tagName: 'label',
        properties: {},
        children: node.children.slice(start, end),
      }
      node.children.splice(start, end - start, label)
    })
  }
}

const WORD_COLUMNS = 8
const NUMBER_COLUMNS = 10
const SHORT_CELL_COLUMNS = 12
const WIDE_CHARACTER =
  /[\u{1100}-\u{11ff}\u{2e80}-\u{a4cf}\u{ac00}-\u{d7a3}\u{f900}-\u{faff}\u{fe30}-\u{fe4f}\u{ff00}-\u{ff60}\u{20000}-\u{3fffd}]/gu

/** Japanese breaks between any two characters, so a table would split a date or a time in two. */
function rehypeShortCells() {
  return (tree: Root) => {
    visit(tree, 'element', (node) => {
      if (node.tagName !== 'td' && node.tagName !== 'th') return
      const text = textOf(node).trim()
      const columns = text.length + (text.match(WIDE_CHARACTER)?.length ?? 0)
      if (columns <= (/\d/.test(text) ? NUMBER_COLUMNS : WORD_COLUMNS))
        node.properties['className'] = ['whitespace-nowrap']
      else if (columns <= SHORT_CELL_COLUMNS)
        node.properties['className'] = ['sm:whitespace-nowrap']
    })
  }
}

const processor = unified()
  .use(remarkParse)
  .use(remarkGfm, { singleTilde: false })
  .use(remarkCjkFriendly)
  .use(remarkCjkStrikethrough, { singleTilde: false })
  .use(remarkCodeMeta)
  .use(remarkRehype, { allowDangerousHtml: true, clobberPrefix: '' })
  .use(rehypeFootnoteTargets)
  .use(rehypeRaw)
  .use(rehypeFragmentTargets)
  .use(rehypeSanitize, schema)
  .use(harden, {
    allowedImagePrefixes: [],
    imageBlockPolicy: 'text-only',
    linkBlockPolicy: 'text-only',
    allowedLinkPrefixes: ['*'],
    allowedProtocols: ['*'],
    allowDataImages: true,
  })
  .use(rehypeAccessibleText)
  .use(rehypeShortCells)

function decodeCharacterReferences(text: string): string {
  return text.replace(
    CHARACTER_REFERENCE,
    (match, decimal: string | undefined, hex: string | undefined, name: string | undefined) => {
      if (name) return decodeNamedCharacterReference(name) || match
      const code = Number.parseInt(decimal ?? hex ?? '', decimal ? 10 : 16)
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match
    },
  )
}

function decodeFragment(fragment: string): string {
  try {
    return decodeURIComponent(fragment)
  } catch {
    return fragment
  }
}

export function htmlIds(markdown: string): Set<string> {
  const ids = new Set<string>()
  for (const match of markdown.matchAll(ID_ATTRIBUTE)) {
    const id = match[1] ?? match[2] ?? match[3]
    if (id) ids.add(decodeCharacterReferences(id))
  }
  return ids
}

function scopeReferences(
  tree: Root,
  prefixed: ReadonlySet<string>,
  rawIds: ReadonlySet<string>,
  scope: string,
) {
  visit(tree, 'element', ({ properties }) => {
    const id = properties['id']
    if (typeof id === 'string') properties['id'] = scope + id
    for (const name of ['ariaDescribedBy', 'ariaLabelledBy']) {
      const refs = properties[name]
      if (Array.isArray(refs)) properties[name] = refs.map((ref) => scope + ref)
    }
    const href = properties['href']
    if (typeof href !== 'string' || !href.startsWith('#')) return
    const fragment = href.slice(1)
    const target = decodeFragment(fragment)
    const prefix = prefixed.has(target) || rawIds.has(target) ? CLOBBER_PREFIX : ''
    properties['href'] = `#${scope}${prefix}${fragment}`
    delete properties['target']
  })
}

export function markdownToHast(markdown: string, rawIds: ReadonlySet<string>, scope = ''): Root {
  const closed = parseBareUrls(markdown, (text) => processor.parse(text))
  const tree = processor.runSync(closed.tree, closed.markdown)
  const prefixed = new Set<string>()
  visit(tree, 'element', ({ properties }) => {
    const id = properties['id']
    if (typeof id === 'string' && id.startsWith(CLOBBER_PREFIX)) {
      prefixed.add(id.slice(CLOBBER_PREFIX.length))
    }
  })
  scopeReferences(tree, prefixed, rawIds, scope)
  return tree
}
