/**
 * Turns one Markdown block into a sanitized HTML tree (hast), with Streamdown 2.8.1's default
 * pipeline (Apache-2.0, see `LICENSE` here): remark-parse and remark-gfm, the fence's meta string
 * kept on the code element, remark-rehype with raw HTML allowed, rehype-raw to parse that HTML,
 * rehype-sanitize with GitHub's schema, and rehype-harden. Footnote and heading IDs get the
 * sanitizer's `user-content-` prefix once, not twice, and in-page links follow them. A task
 * item's checkbox is labelled by its text, and a heading with no text yet is left out.
 *
 * @module
 */

import { decodeNamedCharacterReference } from 'decode-named-character-reference'
import { harden } from 'rehype-harden'
import rehypeRaw from 'rehype-raw'
import rehypeSanitize, { defaultSchema, type Options as Schema } from 'rehype-sanitize'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import remarkRehype from 'remark-rehype'
import { unified, type Plugin } from 'unified'
import { visit } from 'unist-util-visit'
import type { Element, ElementContent, Root } from 'hast'
import type { Root as MarkdownRoot } from 'mdast'

const CLOBBER_PREFIX = 'user-content-'
const ID_ATTRIBUTE = /\sid\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi
const CHARACTER_REFERENCE = /&(?:#(\d+)|#x([\da-f]+)|([a-z][\da-z]*));/gi

/** GitHub's schema, plus `tel:` links, remend's `streamdown:` placeholders, and the fence meta. */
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

/** Keeps a fence's meta string (```` ```ts title=x ````) on its code element as `metastring`. */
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

/** Before raw HTML is parsed, only remark's footnotes have IDs and footnote links. */
const rehypeFootnoteTargets: Plugin<[], Root> = () => (tree, file) => {
  const footer = tree.children.at(-1)
  if (footer?.type !== 'element' || !('dataFootnotes' in footer.properties)) return
  const rawIds = htmlIds(String(file))
  // A raw target keeps its authored name. Move a generated target if it would take that name.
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
      // GFM IDs can themselves contain percent escapes. Encode the literal ID for navigation.
      properties['href'] = `#${encodeURIComponent(noteId(href.slice(1)))}`
    }
  })
}

/** An anchor with an ID but no href is a fragment target, not a URL for harden to block. */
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

/** The elements that end a task item's own text: its nested list or a following block. */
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

/**
 * Wraps each checkbox and the text after it in a label, so the checkbox has a name, and drops
 * headings without text, which `###` is while the rest of its line streams in.
 */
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

const processor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkCodeMeta)
  .use(remarkRehype, { allowDangerousHtml: true, clobberPrefix: '' })
  .use(rehypeFootnoteTargets)
  .use(rehypeRaw)
  .use(rehypeFragmentTargets)
  .use(rehypeSanitize, schema)
  .use(harden, {
    // Model output may carry injected Markdown; a remote image would be fetched without a click
    // and leak whatever the URL encodes, so images render as their alt text.
    allowedImagePrefixes: [],
    imageBlockPolicy: 'text-only',
    allowedLinkPrefixes: ['*'],
    allowedProtocols: ['*'],
    allowDataImages: true,
  })
  .use(rehypeAccessibleText)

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

/** The `id`s written in the text's raw HTML, which in-page links may point to. */
export function htmlIds(markdown: string): Set<string> {
  const ids = new Set<string>()
  for (const match of markdown.matchAll(ID_ATTRIBUTE)) {
    const id = match[1] ?? match[2] ?? match[3]
    if (id) ids.add(decodeCharacterReferences(id))
  }
  return ids
}

/** Keeps each reply's anchors and their ID references within its own rendered instance. */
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

/**
 * The sanitized HTML tree of one block.
 *
 * @param rawIds - The IDs in the whole reply's raw HTML ({@link htmlIds}), which the sanitizer
 *   prefixes, so links to them are prefixed too.
 * @param scope - A prefix unique to this rendered reply, shared by all its blocks.
 */
export function markdownToHast(markdown: string, rawIds: ReadonlySet<string>, scope = ''): Root {
  const tree = processor.runSync(processor.parse(markdown), markdown)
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
