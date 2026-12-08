/**
 * Turns one Markdown block into a sanitized HTML tree (hast), with Streamdown 2.8.1's default
 * pipeline (Apache-2.0, see `LICENSE` here): remark-parse and remark-gfm, the fence's meta string
 * kept on the code element, remark-rehype with raw HTML allowed, rehype-raw to parse that HTML,
 * rehype-sanitize with GitHub's schema, and rehype-harden. Footnote and heading IDs get the
 * sanitizer's `user-content-` prefix once, not twice, and in-page links follow them.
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
import { unified } from 'unified'
import { visit } from 'unist-util-visit'
import type { Nodes, Root } from 'hast'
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

const processor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkCodeMeta)
  .use(remarkRehype, { allowDangerousHtml: true })
  .use(rehypeRaw)
  .use(rehypeFragmentTargets)
  .use(rehypeSanitize, schema)
  .use(harden, {
    allowedImagePrefixes: ['*'],
    allowedLinkPrefixes: ['*'],
    allowedProtocols: ['*'],
    allowDataImages: true,
  })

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

/** Drops the second prefix from IDs remark-rehype and the sanitizer both prefixed. */
function undoublePrefixes(node: Nodes, prefixed: Set<string>): void {
  if (node.type === 'element' && typeof node.properties['id'] === 'string') {
    const id = node.properties['id'].startsWith(CLOBBER_PREFIX + CLOBBER_PREFIX)
      ? node.properties['id'].slice(CLOBBER_PREFIX.length)
      : node.properties['id']
    node.properties['id'] = id
    if (id.startsWith(CLOBBER_PREFIX)) prefixed.add(id.slice(CLOBBER_PREFIX.length))
  }
  if ('children' in node) for (const child of node.children) undoublePrefixes(child, prefixed)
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
    const prefix =
      !fragment.startsWith(CLOBBER_PREFIX) && (prefixed.has(target) || rawIds.has(target))
        ? CLOBBER_PREFIX
        : ''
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
  undoublePrefixes(tree, prefixed)
  scopeReferences(tree, prefixed, rawIds, scope)
  return tree
}
