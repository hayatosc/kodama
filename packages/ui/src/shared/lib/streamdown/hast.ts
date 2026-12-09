/**
 * What a component needs to draw a hast element, in place of the `hast-util-to-jsx-runtime` step
 * Streamdown 2.8.1 (Apache-2.0, see `LICENSE` here) uses for React: the element's attributes as
 * the DOM names them, and the parts Streamdown draws itself (a code block, an image still being
 * written, a paragraph holding only an image).
 *
 * @module
 */

import { stringify as joinCommas } from 'comma-separated-tokens'
import { find, html } from 'property-information'
import { INCOMPLETE_IMAGE_PLACEHOLDER } from 'remend'
import { stringify as joinSpaces } from 'space-separated-tokens'
import type { Element, ElementContent, Properties } from 'hast'

const LANGUAGE_CLASS = /language-([^\s]+)/
const TRAILING_LINE_BREAKS = /\n+$/

/** Elements with no content, drawn without children. */
export const VOID_ELEMENTS: ReadonlySet<string> = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'source',
  'track',
  'wbr',
])

/** remend's link target for a link whose URL has not arrived yet. */
export const INCOMPLETE_LINK = 'streamdown:incomplete-link'

/** An element's attributes as the DOM names them (`className` → `class`). */
export function attributesOf(properties: Properties): Record<string, string | number | boolean> {
  const attributes: Record<string, string | number | boolean> = {}
  for (const [property, value] of Object.entries(properties)) {
    if (value === undefined || value === null || value === false) continue
    const info = find(html, property)
    attributes[info.attribute] = Array.isArray(value)
      ? info.commaSeparated
        ? joinCommas(value)
        : joinSpaces(value.map(String))
      : value
  }
  return attributes
}

function textOf(node: ElementContent): string {
  if (node.type === 'text') return node.value
  if (node.type === 'element') return node.children.map(textOf).join('')
  return ''
}

/** A fenced code block: its language (empty when the fence names none) and its text. */
export type CodeBlock = { language: string; code: string; preId?: string; codeId?: string }

/** The code block a `<pre>` holds, as Streamdown draws `pre > code` itself. */
export function codeBlockOf(element: Element): CodeBlock | undefined {
  if (element.tagName !== 'pre') return undefined
  const [code, ...rest] = element.children.filter(
    (child) => child.type !== 'text' || child.value.trim() !== '',
  )
  if (code?.type !== 'element' || code.tagName !== 'code' || rest.length > 0) return undefined
  const className = code.properties['className']
  const classes = Array.isArray(className) ? className.join(' ') : String(className ?? '')
  return {
    ...(typeof element.properties['id'] === 'string' && { preId: element.properties['id'] }),
    ...(typeof code.properties['id'] === 'string' && { codeId: code.properties['id'] }),
    language: LANGUAGE_CLASS.exec(classes)?.[1] ?? '',
    code: code.children.map(textOf).join('').replace(TRAILING_LINE_BREAKS, ''),
  }
}

/** Whether the element is an image whose URL remend has not seen the end of. */
export function isIncompleteImage(element: Element): boolean {
  return element.tagName === 'img' && element.properties['src'] === INCOMPLETE_IMAGE_PLACEHOLDER
}

/** Whether a paragraph holds nothing but one image, which then stands without the paragraph. */
export function holdsOnlyImage(element: Element): boolean {
  if (element.tagName !== 'p') return false
  const content = element.children.filter(
    (child) => child.type !== 'text' || child.value.trim() !== '',
  )
  return content.length === 1 && content[0]?.type === 'element' && content[0].tagName === 'img'
}
