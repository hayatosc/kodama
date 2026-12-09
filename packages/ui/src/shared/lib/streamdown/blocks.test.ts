/**
 * Checks how Markdown is cut into blocks, also while it grows.
 *
 * @module
 */

import { describe, expect, test } from 'vite-plus/test'
import { hasIncompleteCodeFence, hasTable, parseMarkdownIntoBlocks } from './blocks.js'

describe('parseMarkdownIntoBlocks', () => {
  test('cuts at blocks and keeps the blank lines with the block before them', () => {
    expect(parseMarkdownIntoBlocks('# 見出し\n\n本文です。\n\n- a\n- b\n')).toEqual([
      '# 見出し\n\n',
      '本文です。\n\n',
      '- a\n- b\n',
    ])
  })

  test('the blocks join back into the text', () => {
    const text =
      '段落\n\n```ts\nconst a = 1\n\nconst b = 2\n```\n\n| a | b |\n| - | - |\n| 1 | 2 |\n'
    expect(parseMarkdownIntoBlocks(text).join('')).toBe(text)
  })

  test('keeps an HTML element spread over blank lines in one block', () => {
    const blocks = parseMarkdownIntoBlocks(
      '<details>\n<summary>詳細</summary>\n\n中身\n\n</details>\n\n後',
    )
    expect(blocks).toEqual(['<details>\n<summary>詳細</summary>\n\n中身\n\n</details>\n\n', '後'])
  })

  test('keeps a $$ math block whole', () => {
    expect(parseMarkdownIntoBlocks('$$\na\n\nb\n$$\n\n後')).toEqual(['$$\na\n\nb\n$$\n\n', '後'])
  })

  test('keeps a text with footnotes or link definitions whole', () => {
    const footnote = '本文[^1]\n\n次\n\n[^1]: 注'
    expect(parseMarkdownIntoBlocks(footnote)).toEqual([footnote])
    const definition = '[リンク][a]\n\n次\n\n[a]: https://example.com'
    expect(parseMarkdownIntoBlocks(definition)).toEqual([definition])
  })

  test('keeps a Japanese footnote and its multiword definition together', () => {
    const text = '本文[^注]\n\n[^注]: a longer note'
    expect(parseMarkdownIntoBlocks(text)).toEqual([text])
  })

  test('a growing text splits as the whole text does', () => {
    const text =
      '一つ目の段落。\n\n二つ目の段落。\n\n- 項目\n- 項目\n\n```ts\nconst a = 1\n```\n\n最後'
    let grown: readonly string[] = []
    for (let end = 1; end <= text.length; end += 3) {
      grown = parseMarkdownIntoBlocks(text.slice(0, end))
    }
    grown = parseMarkdownIntoBlocks(text)
    const fresh = [...parseMarkdownIntoBlocks(`${text} `)]
    fresh[fresh.length - 1] = fresh.at(-1)?.slice(0, -1) ?? ''
    expect(grown).toEqual(fresh)
  })

  test('normalizes CRLF line breaks', () => {
    expect(parseMarkdownIntoBlocks('a\r\n\r\nb')).toEqual(['a\n\n', 'b'])
  })
})

describe('hasIncompleteCodeFence', () => {
  test('is true while a fence is open', () => {
    expect(hasIncompleteCodeFence('```ts\nconst a')).toBe(true)
    expect(hasIncompleteCodeFence('```ts\nconst a\n```')).toBe(false)
    expect(hasIncompleteCodeFence('````\n```\n')).toBe(true)
    expect(hasIncompleteCodeFence('~~~\na\n~~~')).toBe(false)
    expect(hasIncompleteCodeFence('~~~\r\na\r\n~~~ \t\r\n')).toBe(false)
    expect(hasIncompleteCodeFence('段落')).toBe(false)
  })

  test.each([
    ['> ~~~ts\n> const x = 1', '> ~~~'],
    ['- > ```ts\n  > const x = 1', '  > ```'],
  ])('follows a fence inside its container: %s', (partial, closer) => {
    expect(hasIncompleteCodeFence(partial)).toBe(true)
    expect(hasIncompleteCodeFence(`${partial}\n${closer}`)).toBe(false)
    expect(hasIncompleteCodeFence(`${partial}\n\noutside`)).toBe(false)
  })

  test.each(['~~~', '```'])('only spaces and tabs may follow a closing %s fence', (fence) => {
    for (const suffix of ['js', ' \tcontent', '\u00a0']) {
      const partial = `${fence}markdown\n${fence}${suffix}`
      expect(hasIncompleteCodeFence(partial)).toBe(true)
      expect(hasIncompleteCodeFence(`${partial}\n${fence} \t`)).toBe(false)
    }
  })
})

describe('hasTable', () => {
  test('finds a table by its delimiter row', () => {
    expect(hasTable('| a | b |\n| - | :-: |')).toBe(true)
    expect(hasTable('a | b')).toBe(false)
  })
})
