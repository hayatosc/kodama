import { escapeXml, unescapeXml } from 'office-package'

export const DOCUMENT = 'word/document.xml'
export const PRESENTATION = 'ppt/presentation.xml'
export const WORD = {
  prefix: 'w',
  space: ' xml:space="preserve"',
  breaks: { 'w:tab': '\t', 'w:br': '\n', 'w:cr': '\n' },
}
export const SLIDES = { prefix: 'a', space: '', breaks: { 'a:br': '\n' } }
const TOKEN =
  /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<\/[^>]+>|<(?:[^>"']|"[^"]*"|'[^']*')+>|[^<]+/g

export function parse(xml) {
  const root = { name: '', attributes: '', children: [] }
  const open = [root]
  for (const [token] of xml.matchAll(TOKEN)) {
    const parent = open.at(-1)
    if (token.startsWith('</')) open.pop()
    else if (/^<[^!?]/.test(token)) {
      const [, name, attributes, end] = /^<([^\s/>]+)([\s\S]*?)(\/?)>$/.exec(token)
      const node = { name, attributes, children: [] }
      parent.children.push(node)
      if (!end) open.push(node)
    } else parent.children.push(token)
  }
  return root
}
export const write = (node) =>
  typeof node === 'string'
    ? node
    : node.name === ''
      ? node.children.map(write).join('')
      : node.children.length === 0
        ? `<${node.name}${node.attributes}/>`
        : `<${node.name}${node.attributes}>${node.children.map(write).join('')}</${node.name}>`

export const element = (name, attributes = '', children = []) => ({ name, attributes, children })
export const child = (node, name) => node?.children.find((one) => one.name === name)
export const copy = (node) => structuredClone(node)

/** Elements by name with their parents, not looking inside the ones named in `outside`. */
export function* find(node, name, outside = [], parents = []) {
  for (const one of node.children) {
    if (typeof one === 'string') continue
    if (one.name === name) yield { node: one, parents: [...parents, node] }
    if (!outside.includes(one.name)) yield* find(one, name, outside, [...parents, node])
  }
}

/** The pieces of text of a paragraph, without those of text boxes inside it. */
export function pieces(paragraph, kind) {
  const found = []
  const visit = (node) => {
    for (const one of node.children) {
      if (typeof one === 'string' || one.name === `${kind.prefix}:p`) continue
      if (one.name === `${kind.prefix}:t`)
        found.push({ node: one, text: unescapeXml(one.children.join('')) })
      else if (Object.hasOwn(kind.breaks, one.name)) found.push({ text: kind.breaks[one.name] })
      else visit(one)
    }
  }
  visit(paragraph)
  return found
}
export const textOf = (paragraph, kind) =>
  pieces(paragraph, kind)
    .map(({ text }) => text)
    .join('')
export const paragraphsOf = (node, kind) => [...find(node, `${kind.prefix}:p`)]
export const allText = (node, kind) =>
  paragraphsOf(node, kind)
    .map((one) => textOf(one.node, kind))
    .join('\n')

/** The text of a table cell. Only a workbook calculates, so a formula would be shown as it is. */
export function cellText(value) {
  const text = String(value ?? '')
  if (/^=\s*(?:[A-Z]+\(|\$?[A-Z]{1,3}\$?\d)/.test(text))
    throw new Error(
      `A table in a Word file or on a slide does not calculate ${text}. Calculate it in code and give the result`,
    )
  return text
}

export function setText(node, text, kind) {
  node.children = text ? [escapeXml(text)] : []
  if (kind.space && !node.attributes.includes('xml:space')) node.attributes += kind.space
}
