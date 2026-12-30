import { codeBlockOf, textOf, VOID_ELEMENTS } from './hast.js'
import { markdownTrees } from './trees.js'
import type { Element, ElementContent, RootContent } from 'hast'

const PARAGRAPHS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'summary'])
const CONTAINERS = new Set(['blockquote', 'details', 'div', 'section'])
const WEB_LINK = /^https?:/

type Content = ElementContent | RootContent

function isElement(node: Content): node is Element {
  return node.type === 'element'
}

function escape(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function linkOf({ properties }: Element): string | undefined {
  const href = properties['href']
  return typeof href === 'string' && !href.startsWith('#') ? href : undefined
}

function isChecked({ properties }: Element): boolean {
  return properties['checked'] === true
}

function htmlOf(node: Content): string {
  if (node.type === 'text') return escape(node.value)
  if (!isElement(node)) return ''
  if (node.tagName === 'input') return isChecked(node) ? '☑ ' : '☐ '
  const inner = node.children.map(htmlOf).join('')
  if (node.tagName === 'label' || node.tagName === 'span') return inner
  const start = node.properties['start']
  const attributes =
    node.tagName === 'a'
      ? ` href="${escape(linkOf(node) ?? '')}"`
      : node.tagName === 'ol' && typeof start === 'number'
        ? ` start="${start}"`
        : ''
  if (node.tagName === 'a' && linkOf(node) === undefined) return inner
  return VOID_ELEMENTS.has(node.tagName)
    ? `<${node.tagName}>`
    : `<${node.tagName}${attributes}>${inner}</${node.tagName}>`
}

function inlineText(node: Content): string {
  if (node.type === 'text') return node.value.replaceAll('\n', ' ')
  if (!isElement(node)) return ''
  if (node.tagName === 'br') return '\n'
  if (node.tagName === 'input') return isChecked(node) ? '☑' : '☐'
  const inner = node.children.map(inlineText).join('')
  const link = node.tagName === 'a' ? linkOf(node) : undefined
  return link !== undefined &&
    WEB_LINK.test(link) &&
    URL.canParse(link) &&
    !showsAddress(inner, link)
    ? `${inner} (${link})`
    : inner
}

function showsAddress(text: string, link: string): boolean {
  const { href } = new URL(link)
  return URL.parse(text)?.href === href || URL.parse(`http://${text}`)?.href === href
}

function trimLines(text: string): string {
  return text.replaceAll(/ *\n */g, '\n').trim()
}

function listText(list: Element): string {
  const start = list.properties['start']
  let number = typeof start === 'number' ? start : 1
  return list.children
    .filter(isElement)
    .map((item) => {
      const marker = list.tagName === 'ol' ? `${number++}. ` : '- '
      const [first = '', ...rest] = blocksText(item.children, '\n').split('\n')
      return [marker + first, ...rest.map((line) => (line === '' ? '' : `  ${line}`))].join('\n')
    })
    .join('\n')
}

function rowsOf(table: Element): Element[] {
  return table.children
    .filter(isElement)
    .flatMap((child) => (child.tagName === 'tr' ? [child] : rowsOf(child)))
}

function tableText(table: Element): string {
  return rowsOf(table)
    .map((row) =>
      row.children
        .filter(isElement)
        .map((cell) => trimLines(cell.children.map(inlineText).join('')).replaceAll('\n', ' '))
        .join('\t'),
    )
    .join('\n')
}

function blockText(node: Element): string | undefined {
  if (node.tagName === 'pre') return codeBlockOf(node)?.code ?? textOf(node)
  if (node.tagName === 'ul' || node.tagName === 'ol') return listText(node)
  if (node.tagName === 'table') return tableText(node)
  if (node.tagName === 'hr') return '----------'
  if (PARAGRAPHS.has(node.tagName)) return trimLines(node.children.map(inlineText).join(''))
  if (CONTAINERS.has(node.tagName)) return blocksText(node.children, '\n\n')
  return undefined
}

function blocksText(nodes: readonly Content[], separator: string): string {
  const blocks: string[] = []
  let inline = ''
  const flush = () => {
    const text = trimLines(inline)
    if (text !== '') blocks.push(text)
    inline = ''
  }
  for (const node of nodes) {
    const block = isElement(node) ? blockText(node) : undefined
    if (block === undefined) inline += inlineText(node)
    else {
      flush()
      if (block !== '') blocks.push(block)
    }
  }
  flush()
  return blocks.join(separator)
}

/** A reply as another app should receive it: formatted, and as text without Markdown marks. */
export function copyOfMarkdown(markdown: string): { html: string; text: string } {
  const nodes = markdownTrees(markdown, '').flatMap((tree) => tree.children)
  return { html: nodes.map(htmlOf).join(''), text: blocksText(nodes, '\n\n') }
}
