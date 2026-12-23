import { describe, expect, test } from 'vite-plus/test'
import { editedConfig, reconcileName } from './config-drafts.svelte.js'

describe('reconcileName', () => {
  const at = (displayName: string, slug = 'slug') => ({ displayName, slug })
  const typed = (value: string) => ({
    ...reconcileName(at('old'), undefined),
    displayName: { base: 'old', value },
  })

  test('each field follows the saved value until it is changed', () => {
    expect(reconcileName(at('new'), typed('old')).displayName.value).toBe('new')
    const next = reconcileName(at('new', 'moved'), typed('mine'))
    expect(next.displayName).toEqual({ base: 'new', value: 'mine' })
    expect(next.slug.value).toBe('moved')
  })

  test('an edit that was saved elsewhere follows the next saved value', () => {
    const saved = reconcileName(at('mine'), typed('mine'))
    expect(reconcileName(at('newer'), saved).displayName.value).toBe('newer')
  })

  test('surrounding whitespace is kept while typing but does not count as a change', () => {
    expect(reconcileName(at('old'), typed('old ')).displayName.value).toBe('old ')
    expect(reconcileName(at('new'), typed('old ')).displayName.value).toBe('new')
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
