import { describe, expect, test } from 'vite-plus/test'
import { editedConfig, editedValue } from './config-drafts.svelte.js'

describe('editedValue', () => {
  test('follows the saved value until the field is changed', () => {
    expect(editedValue(undefined, 'new')).toBe('new')
    expect(editedValue({ base: 'old', value: 'old' }, 'new')).toBe('new')
    expect(editedValue({ base: 'old', value: 'mine' }, 'new')).toBe('mine')
  })

  test('surrounding whitespace is kept while typing but does not count as a change', () => {
    expect(editedValue({ base: 'old', value: 'old ' }, 'old')).toBe('old ')
    expect(editedValue({ base: 'old', value: 'old ' }, 'new')).toBe('new')
  })
})

describe('editedConfig', () => {
  const saved = { version: 2, settings: { a: 2 } }
  const base = { version: 1, json: 'v1' }

  test('follows the saved config without edits', () => {
    const current = { version: 2, json: '{\n  "a": 2\n}' }
    const fresh = { base: current, json: current.json, comment: '' }
    expect(editedConfig(undefined, saved)).toEqual(fresh)
    expect(editedConfig({ base, json: 'v1', comment: '' }, saved)).toEqual(fresh)
    expect(editedConfig(undefined, undefined)).toBeUndefined()
  })

  test('an edited JSON or comment stays on the version it started from', () => {
    const json = { base, json: 'mine', comment: '' }
    const comment = { base, json: 'v1', comment: 'memo' }
    expect(editedConfig(json, saved)).toBe(json)
    expect(editedConfig(comment, saved)).toBe(comment)
    expect(editedConfig(comment, undefined)).toBe(comment)
  })
})
