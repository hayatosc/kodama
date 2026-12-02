/**
 * Checks how hast elements become attributes and code blocks.
 *
 * @module
 */

import { describe, expect, test } from 'vite-plus/test'
import { attributesOf, codeBlockOf, holdsOnlyImage, isIncompleteImage } from './hast.js'
import { markdownToHast } from './processor.js'
import type { Element } from 'hast'

function first(markdown: string): Element {
  const node = markdownToHast(markdown, new Set()).children.find(
    (child) => child.type === 'element',
  )
  if (node?.type !== 'element') throw new TypeError('No element')
  return node
}

describe('attributesOf', () => {
  test('names attributes as the DOM does and joins lists', () => {
    expect(attributesOf({ className: ['a', 'b'], dataFootnoteRef: true, title: 'x' })).toEqual({
      class: 'a b',
      'data-footnote-ref': true,
      title: 'x',
    })
    expect(attributesOf({ hidden: false, title: undefined })).toEqual({})
  })
})

describe('codeBlockOf', () => {
  test('reads the language and the code without trailing line breaks', () => {
    expect(codeBlockOf(first('```ts\nconst a = 1\n```'))).toEqual({
      language: 'ts',
      code: 'const a = 1',
    })
    expect(codeBlockOf(first('```\nplain\n```'))).toEqual({ language: '', code: 'plain' })
    expect(codeBlockOf(first('段落'))).toBeUndefined()
  })
})

describe('images', () => {
  test('a paragraph with only an image, and an image still being written', () => {
    expect(holdsOnlyImage(first('![alt](https://example.com/a.png)'))).toBe(true)
    expect(holdsOnlyImage(first('文 ![alt](https://example.com/a.png)'))).toBe(false)
    const image = first('![alt](streamdown:incomplete-image)').children[0]
    expect(image?.type === 'element' && isIncompleteImage(image)).toBe(true)
  })
})
