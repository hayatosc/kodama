/** Concurrent edits, stale saves and explicit conflict recovery. @module */
import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test'
import { createSettingsEditor } from './settings-editor.svelte.js'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

function setup() {
  let remote = { version: 1, edit: 'initial' }
  const write = vi.fn(async (version: number, edit: string) => {
    if (remote.version !== version) throw new Error('version_conflict')
    remote = { version: version + 1, edit }
    return { version: remote.version, result: 'saved' as const }
  })
  const editor = createSettingsEditor(
    remote,
    (a, b) => a === b,
    write,
    async () => remote,
    () => {},
    600,
  )
  return {
    editor,
    write,
    remoteEdit: (edit: string) => {
      remote = { version: remote.version + 1, edit }
    },
  }
}

test('a newer draft survives a failed in-flight write and saves on its unchanged base', async () => {
  const { editor, write } = setup()
  const first = Promise.withResolvers<{ version: number; result: 'saved' }>()
  write.mockImplementationOnce(() => first.promise)
  editor.change('first')
  await vi.advanceTimersByTimeAsync(600)
  editor.change('newer')
  first.reject(new Error('temporary'))
  await vi.advanceTimersByTimeAsync(601)
  expect(editor.draft).toBe('newer')
  expect(editor.base).toEqual({ version: 2, edit: 'newer' })
  expect(write.mock.calls).toEqual([
    [1, 'first'],
    [1, 'newer'],
  ])
})

test('own in-flight version is not an external conflict and stale reads cannot roll it back', async () => {
  const { editor, write } = setup()
  const first = Promise.withResolvers<{ version: number; result: 'saved' }>()
  write
    .mockImplementationOnce(() => first.promise)
    .mockResolvedValueOnce({ version: 3, result: 'saved' })
  editor.change('first')
  await vi.advanceTimersByTimeAsync(600)
  editor.loaded({ version: 2, edit: 'first' })
  editor.change('second')
  first.resolve({ version: 2, result: 'saved' })
  await vi.advanceTimersByTimeAsync(600)
  editor.loaded({ version: 1, edit: 'initial' })
  editor.change('second')
  expect(await editor.settle()).toBe('saved')
  expect(editor.draft).toBe('second')
  expect(write.mock.calls).toEqual([
    [1, 'first'],
    [2, 'second'],
  ])
})

test('another version stops writes until an explicit decision, including a second race', async () => {
  const { editor, write, remoteEdit } = setup()
  editor.change('mine')
  remoteEdit('theirs')
  await vi.advanceTimersByTimeAsync(600)
  expect(editor.conflict).toBe(true)
  expect(editor.draft).toBe('mine')
  expect(await editor.settle()).toBe('unsaved')
  editor.change('mine again')
  await vi.advanceTimersByTimeAsync(1200)
  expect(write).toHaveBeenCalledTimes(1)
  await editor.resolve(true)
  remoteEdit('theirs again')
  await vi.advanceTimersByTimeAsync(600)
  expect(editor.conflict).toBe(true)
  expect(write.mock.calls).toEqual([
    [1, 'mine'],
    [2, 'mine again'],
  ])
  remoteEdit('newest')
  await editor.resolve(false)
  expect(editor.draft).toBe('newest')
  expect(await editor.settle()).toBe('saved')
  expect(write).toHaveBeenCalledTimes(2)
})

test('reapplying stores the draft on the latest base, independently of a second agent', async () => {
  const a = setup()
  const b = setup()
  a.editor.change('draft A')
  a.remoteEdit('external A')
  b.editor.change('draft B')
  await vi.advanceTimersByTimeAsync(600)
  expect(b.editor.conflict).toBe(false)
  await a.editor.resolve(true)
  expect(await a.editor.settle()).toBe('saved')
  expect(a.write.mock.calls).toEqual([
    [1, 'draft A'],
    [2, 'draft A'],
  ])
  expect(b.write.mock.calls).toEqual([[1, 'draft B']])
})

test('a persistently failing request is bounded and retryable without losing the draft', async () => {
  const { editor, write } = setup()
  write.mockRejectedValue(new Error('offline'))
  editor.change('mine')
  await vi.advanceTimersByTimeAsync(6000)
  expect(write).toHaveBeenCalledTimes(2)
  expect(editor.retryNeeded).toBe(true)
  expect(editor.conflict).toBe(false)
  expect(editor.draft).toBe('mine')
  write.mockResolvedValueOnce({ version: 2, result: 'saved' })
  editor.retry()
  expect(await editor.settle()).toBe('saved')
})
