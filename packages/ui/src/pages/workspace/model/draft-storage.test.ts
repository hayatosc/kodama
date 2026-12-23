import { beforeEach, describe, expect, test } from 'vite-plus/test'
import { readDrafts, writeDrafts } from './draft-storage.js'

const values = new Map<string, string>()

beforeEach(() => {
  values.clear()
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    },
  })
})

describe('draft storage', () => {
  test('restores each agent’s text and forgets emptied drafts', () => {
    writeDrafts({ a: '書きかけ\n2行目', b: '  ' })
    expect(readDrafts()).toEqual({ a: '書きかけ\n2行目' })
    writeDrafts({ a: '' })
    expect(values.size).toBe(0)
  })

  test('ignores stored values that are not drafts', () => {
    for (const stored of ['{', '[]x', '{"a":1}', 'null']) {
      values.set('kodama.drafts', stored)
      expect(readDrafts()).toEqual({})
    }
  })
})
