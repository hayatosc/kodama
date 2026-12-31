import { stringify as joinCommas } from 'comma-separated-tokens'
import { find, html } from 'property-information'
import { stringify as joinSpaces } from 'space-separated-tokens'
import type { Element, ElementContent, Properties } from 'hast'

const LANGUAGE_CLASS = /language-([^\s]+)/
const TRAILING_LINE_BREAKS = /\n+$/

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

export const INCOMPLETE_LINK = 'streamdown:incomplete-link'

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

export function textOf(node: ElementContent): string {
  if (node.type === 'text') return node.value
  if (node.type === 'element') return node.children.map(textOf).join('')
  return ''
}

export type CodeBlock = { language: string; code: string; preId?: string; codeId?: string }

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
