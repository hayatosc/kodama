import { beforeEach, describe, expect, test } from 'vite-plus/test'
import { createDrafts } from './drafts.svelte.js'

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

function restored() {
  const drafts = createDrafts()
  drafts.load()
  return drafts
}

describe('createDrafts', () => {
  test('restores each agent’s text and forgets emptied drafts', () => {
    const drafts = restored()
    drafts.set('a', '書きかけ\n2行目')
    drafts.set('b', '  ')
    expect(restored().of('a')).toBe('書きかけ\n2行目')
    expect(restored().of('b')).toBe('')
    drafts.set('a', '')
    expect(values.size).toBe(0)
  })

  test('text typed before loading joins the stored drafts', () => {
    restored().set('a', '保存済み')
    const drafts = createDrafts()
    drafts.set('b', '先に入力')
    drafts.load()
    expect([restored().of('a'), restored().of('b')]).toEqual(['保存済み', '先に入力'])
  })

  test('ignores stored values that are not drafts', () => {
    for (const stored of ['{', '[]x', '{"a":1}', 'null']) {
      values.set('kodama.drafts', stored)
      expect(restored().of('a')).toBe('')
    }
  })
})
