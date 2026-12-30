import { describe, expect, test } from 'vite-plus/test'
import { parseMarkdownIntoBlocks } from './blocks.js'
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
  test('never loads a remote image, from Markdown or raw HTML', () => {
    const tree = markdownToHast(
      '![secret](https://evil.example/?d=1)\n\n<img src="https://evil.example/x" alt="raw">',
      new Set(),
    )
    expect(find(tree, 'img')).toEqual([])
    expect(JSON.stringify(tree)).toContain('secret')
  })

  test('keeps short table cells such as dates and times on one line', () => {
    const tree = markdownToHast(
      '| 日程 | 進め方・留意点 |\n| - | - |\n| **1日目** | 荷物を預けられるか宿に確認 |\n| 11:00〜13:00 | plain words that may wrap |\n| 約2,300行 | 手入力のみ |',
      new Set(),
    )
    const kept = [...find(tree, 'th'), ...find(tree, 'td')].map(
      ({ properties }) => properties['className'],
    )
    const [always, wide] = [['whitespace-nowrap'], ['sm:whitespace-nowrap']]
    expect(kept).toEqual([always, undefined, always, undefined, wide, undefined, always, wide])
  })

  test('renders bold text that ends in a symbol right before Japanese text', () => {
    for (const markdown of [
      '気温は**4.8℃**です',
      'これは**「重要」**です',
      '**注意：**次に',
      '値段は**1,000円（税込）**です',
    ])
      expect(find(markdownToHast(markdown, new Set()), 'strong')).toHaveLength(1)
    const pair = find(markdownToHast('**「東京」**と**「大阪」**の差', new Set()), 'strong')
    expect(pair.map(({ children }) => children)).toMatchObject([
      [{ value: '「東京」' }],
      [{ value: '「大阪」' }],
    ])
  })

  test('strikes through text that ends in a symbol, but not a range written with a tilde', () => {
    for (const markdown of ['~~旧価格（税込）~~新価格', '価格は~~「1,000円」~~900円です'])
      expect(find(markdownToHast(markdown, new Set()), 'del')).toHaveLength(1)
    expect(find(markdownToHast('10~20分、30~40分', new Set()), 'del')).toEqual([])
  })

  test.each([
    ['詳しくはhttps://a.com/bをご覧ください。', ['https://a.com/b']],
    ['（https://a.com/b）と「https://a.com/」', ['https://a.com/b', 'https://a.com/']],
    ['https://a.com/を開く、https://a.com/c。', ['https://a.com/', 'https://a.com/c']],
    ['**https://a.com/bの説明**です', ['https://a.com/b']],
    ['www.a.com/b_c_dです、www.a.com/eの順', ['www.a.com/b_c_d', 'www.a.com/e']],
    [
      'https://a.com/wiki/日本 と https://a.com/wiki/さくら',
      ['https://a.com/wiki/日本', 'https://a.com/wiki/さくら'],
    ],
    ['https://a.com/2026-報告書.pdfです', ['https://a.com/2026-報告書.pdf']],
    ['[https://a.com/を](https://a.com/を)', ['https://a.com/を']],
    ['`https://a.com/を`', []],
  ])('a bare URL ends before the Japanese that follows it: %s', (markdown, urls) => {
    const links = find(markdownToHast(markdown, new Set()), 'a')
    expect(links.map(({ children }) => children)).toMatchObject(urls.map((value) => [{ value }]))
    expect(links.map(({ properties }) => decodeURI(String(properties['href'])))).toEqual(
      urls.map((url) => new URL(url.replace(/^www/, 'http://www')).href).map(decodeURI),
    )
  })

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

  test('labels a task checkbox with its item text, not the nested list', () => {
    const tree = markdownToHast('- [ ] 親\n  - [x] 子', new Set())
    const labels = find(tree, 'label')
    expect(labels).toHaveLength(2)
    const [parent, child] = labels
    expect(parent?.children[0]).toMatchObject({ tagName: 'input' })
    expect(find(parent ?? tree, 'ul')).toHaveLength(0)
    expect(find(child ?? tree, 'input')[0]?.properties).toMatchObject({ checked: true })
  })

  test('leaves out a heading that has no text yet', () => {
    expect(find(markdownToHast('###', new Set()), 'h3')).toHaveLength(0)
    expect(find(markdownToHast('### 見出し', new Set()), 'h3')).toHaveLength(1)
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

  test('each rendered reply keeps its own footnotes, backrefs and accessible label', () => {
    for (const scope of ['first-', 'second-']) {
      const tree = markdownToHast(
        '本文[^1] [外部](https://example.org)\n\n[^1]: 注',
        new Set(),
        scope,
      )
      const ids = elements(tree).map(({ properties }) => properties['id'])
      const [ref, external, back] = find(tree, 'a').map(({ properties }) => properties)
      expect(ref?.['href']).toBe(`#${scope}user-content-fn-1`)
      expect(back?.['href']).toBe(`#${scope}user-content-fnref-1`)
      for (const local of [ref, back]) {
        expect(local).not.toHaveProperty('target')
        expect(ids).toContain(String(local?.['href']).slice(1))
      }
      expect(ref?.['ariaDescribedBy']).toEqual([`${scope}user-content-footnote-label`])
      expect(ids).toContain(`${scope}user-content-footnote-label`)
      expect(external?.['target']).toBe('_blank')
    }
  })

  test.each(['id', 'ID', 'Id', 'iD'])('links across blocks to a raw HTML %s attribute', (attr) => {
    const markdown = `<a ${attr}="Top"></a>\n\n[Back](#Top)`
    const blocks = parseMarkdownIntoBlocks(markdown)
    expect(blocks).toHaveLength(2)
    const ids = htmlIds(markdown)
    const trees = blocks.map((block) => markdownToHast(block, ids, 'reply-'))
    expect(trees.flatMap((tree) => find(tree, 'span'))[0]?.properties['id']).toBe(
      'reply-user-content-Top',
    )
    expect(trees.flatMap((tree) => find(tree, 'a'))[0]?.properties['href']).toBe(
      '#reply-user-content-Top',
    )
  })

  test('preserves raw prefixes without redirecting footnote links to raw targets', () => {
    const names = ['intro', 'user-content-intro', 'user-content-fn-1', 'user-content-fnref-1']
    const sections = names.map((id) => `<b id="${id}">${id}</b>`)
    const links = names.map((id) => `[${id}](#${id})`)
    const markdown = [...sections, ...links, '本文[^1]', '[^1]: note'].join('\n\n')
    const tree = markdownToHast(markdown, htmlIds(markdown), 'reply-')
    const targets = find(tree, 'b').map(({ properties }) => properties['id'])
    expect(new Set(targets).size).toBe(names.length)
    const anchors = find(tree, 'a').map(({ properties }) => properties['href'])
    expect(anchors.slice(0, names.length)).toEqual(targets.map((id) => `#${id}`))
    expect(anchors.slice(names.length)).toEqual([
      '#reply-user-content-fn-1',
      '#reply-user-content-fnref-1',
    ])
    expect(new Set(anchors).size).toBe(anchors.length)
  })

  test('a raw footnote-like ID does not take the generated destination', () => {
    const markdown = '<i id="fn-1">Raw</i> [Raw](#fn-1) note[^1]\n\n[^1]: body'
    const tree = markdownToHast(markdown, htmlIds(markdown), 'reply-')
    const [raw, note] = find(tree, 'a')
    const rawId = find(tree, 'i')[0]?.properties['id']
    const noteId = find(tree, 'li')[0]?.properties['id']
    expect(rawId).not.toBe(noteId)
    expect(raw?.properties['href']).toBe(`#${rawId}`)
    expect(note?.properties['href']).toBe(`#${noteId}`)
  })

  test('keeps the contents of a fragment target but strips its event handler', () => {
    const tree = markdownToHast('<a ID="top" onclick="x()"><em>Top</em></a>', new Set())
    const [target] = find(tree, 'span')
    expect(target?.properties).toEqual({ id: 'user-content-top' })
    expect(target?.children[0]).toMatchObject({ type: 'element', tagName: 'em' })
  })

  test.each(['javascript:x()', ''])('still blocks a link with an ID and href="%s"', (href) => {
    const tree = markdownToHast(`<a ID="bad" href="${href}">Bad</a>`, new Set())
    expect(elements(tree).map(({ properties }) => properties['id'])).not.toContain(
      'user-content-bad',
    )
    expect(find(tree, 'a')).toHaveLength(0)
    expect(JSON.stringify(tree)).not.toContain('[blocked]')
    expect(JSON.stringify(tree)).toContain('Bad')
  })
})

describe('htmlIds', () => {
  test('reads quoted, unquoted, and escaped IDs', () => {
    expect(htmlIds(`<a id="a"></a><b id='b'></b><i id=c></i><s id="&amp;d"></s>`)).toEqual(
      new Set(['a', 'b', 'c', '&d']),
    )
  })
})
