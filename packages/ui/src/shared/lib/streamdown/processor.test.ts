/**
 * Checks the Markdown-to-hast pipeline: GFM, raw HTML, sanitizing, and footnote IDs.
 *
 * @module
 */

import { describe, expect, test } from 'vite-plus/test'
import { htmlIds, markdownToHast } from './processor.js'
import type { Element, Nodes } from 'hast'

function elements(node: Nodes): Element[] {
  const own = node.type === 'element' ? [node] : []
  const children = 'children' in node ? node.children.flatMap(elements) : []
  return [...own, ...children]
}

function find(node: Nodes, tagName: string): Element[] {
  return elements(node).filter((element) => element.tagName === tagName)
}

describe('markdownToHast', () => {
  test('renders GFM: tables, task lists, strikethrough, and autolinks', () => {
    const tree = markdownToHast(
      '| a |\n| - |\n| 1 |\n\n- [x] 済み\n\n~~古い~~ https://example.com',
      new Set(),
    )
    expect(find(tree, 'table')).toHaveLength(1)
    expect(find(tree, 'input')[0]?.properties).toMatchObject({ type: 'checkbox', checked: true })
    expect(find(tree, 'del')).toHaveLength(1)
    expect(find(tree, 'a')[0]?.properties['href']).toBe('https://example.com/')
  })

  test('keeps the fence language and meta on the code element', () => {
    const [code] = find(markdownToHast('```ts title=a.ts\nconst a = 1\n```', new Set()), 'code')
    expect(code?.properties).toMatchObject({ className: ['language-ts'], metastring: 'title=a.ts' })
  })

  test('parses safe raw HTML and drops scripts, handlers, and javascript: links', () => {
    const tree = markdownToHast(
      '<kbd onclick="x()">K</kbd><script>alert(1)</script> [a](javascript:alert(1))',
      new Set(),
    )
    expect(find(tree, 'kbd')[0]?.properties).toEqual({})
    expect(find(tree, 'script')).toHaveLength(0)
    expect(find(tree, 'a').map((link) => link.properties['href'])).not.toContain(
      'javascript:alert(1)',
    )
  })

  test('prefixes footnote IDs once and links to them', () => {
    const tree = markdownToHast('本文[^1]\n\n[^1]: 注', new Set())
    const ids = elements(tree).flatMap((element) =>
      typeof element.properties['id'] === 'string' ? [element.properties['id']] : [],
    )
    expect(ids).toContain('user-content-fn-1')
    expect(ids.every((id) => !id.startsWith('user-content-user-content-'))).toBe(true)
    expect(find(tree, 'a').map((link) => link.properties['href'])).toContain('#user-content-fn-1')
  })

  test('points in-page links at raw HTML IDs', () => {
    const markdown = '<a id="top"></a>\n\n[上へ](#top)'
    const tree = markdownToHast(markdown, htmlIds(markdown))
    expect(find(tree, 'a').map((link) => link.properties['href'])).toContain('#user-content-top')
  })
})

describe('htmlIds', () => {
  test('reads quoted, unquoted, and escaped IDs', () => {
    expect(htmlIds(`<a id="a"></a><b id='b'></b><i id=c></i><s id="&amp;d"></s>`)).toEqual(
      new Set(['a', 'b', 'c', '&d']),
    )
  })
})
