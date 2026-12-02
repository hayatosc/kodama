/**
 * Checks code highlighting: lazy loading, the cache, and a block tokenized as it grows.
 *
 * @module
 */

import { describe, expect, test } from 'vite-plus/test'
import { highlight, styleOf, type Highlighted } from './highlight.js'

function highlighted(code: string, language: string, incomplete = false): Promise<Highlighted> {
  return new Promise((resolve) => {
    const hit = highlight({ code, language, incomplete }, resolve)
    if (hit) resolve(hit)
  })
}

const text = (result: Highlighted) =>
  result.tokens.map((line) => line.map((token) => token.content).join('')).join('\n')

describe('languages', () => {
  test('any bundled grammar by name or alias; other languages stay plain', async () => {
    let unknown = false
    highlight({ code: 'x', language: 'kodama-script', incomplete: false }, () => {
      unknown = true
    })
    expect(text(await highlighted('echo hi', 'Bash'))).toBe('echo hi')
    expect(text(await highlighted('IDENTIFICATION DIVISION.', 'cobol'))).toBe(
      'IDENTIFICATION DIVISION.',
    )
    expect(unknown).toBe(false)
    expect(highlight({ code: 'x', language: '', incomplete: false }, () => {})).toBeUndefined()
  })
})

describe('highlight', () => {
  test('colors tokens with the design tokens and caches a closed block', async () => {
    const code = 'const a = "x" // note'
    const result = await highlighted(code, 'ts')
    expect(text(result)).toBe(code)
    const colors = result.tokens.flat().map((token) => token.color)
    expect(colors).toContain('var(--shiki-token-keyword, var(--live))')
    expect(colors).toContain('var(--shiki-token-string-expression, var(--running))')
    expect(highlight({ code, language: 'TS', incomplete: false }, () => {})).toBe(result)
  })

  test('a growing block keeps its offsets and lines as it grows', async () => {
    const lines = ['const a = 1', 'const b = `', 'two`', 'const c = 3']
    for (let count = 1; count <= lines.length; count += 1) {
      const code = lines.slice(0, count).join('\n')
      const result = await highlighted(code, 'ts', count < lines.length)
      expect(text(result)).toBe(code)
      const last = result.tokens.at(-1)?.at(0)
      expect(last?.offset).toBe(code.lastIndexOf('\n') + 1)
    }
  })
})

describe('styleOf', () => {
  test('turns font style bits into CSS', () => {
    expect(styleOf({ content: 'a', offset: 0, color: 'red', fontStyle: 1 })).toBe(
      'color: red; font-style: italic',
    )
    expect(styleOf({ content: 'a', offset: 0, fontStyle: 2 })).toBe('font-weight: 600')
    expect(styleOf({ content: 'a', offset: 0 })).toBe('')
  })
})
