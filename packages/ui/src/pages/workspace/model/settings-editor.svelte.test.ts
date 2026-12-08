/** Concurrent edits, stale saves and explicit conflict recovery. @module */
import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test'
import { createSettingsEditor } from './settings-editor.svelte.js'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

function setup() {
  let remote = { version: 1, edit: 'initial' }
  const committed = new Map<string, number>()
  const store = (version: number, edit: string, requestId: string) => {
    const replay = committed.get(requestId)
    if (replay === version + 1) return { version: replay, result: 'saved' as const }
    if (remote.version !== version) return 'conflict' as const
    remote = { version: version + 1, edit }
    committed.set(requestId, remote.version)
    return { version: remote.version, result: 'saved' as const }
  }
  const write = vi.fn(
    async (...args: Parameters<typeof store>): Promise<ReturnType<typeof store> | 'rejected'> =>
      store(...args),
  )
  const editor = createSettingsEditor(
    remote,
    (a, b) => a === b,
    (base, draft, latest) => (base === draft ? latest : draft),
    write,
    async () => remote,
    () => {},
    600,
  )
  return {
    editor,
    write,
    store,
    remoteEdit: (edit: string) => {
      remote = { version: remote.version + 1, edit }
    },
  }
}

test.each(['waiting', 'flushed'])('retiring withdraws a %s save', async (state) => {
  const { editor, write } = setup()
  editor.change('mine')
  if (state === 'flushed') editor.flush()
  editor.retire()
  await vi.runAllTimersAsync()
  expect(write).not.toHaveBeenCalled()
})

test('retiring does not retry a late failure or write a later draft', async () => {
  const { editor, write } = setup()
  const first = Promise.withResolvers<never>()
  write.mockImplementationOnce(() => first.promise)
  editor.change('first')
  await vi.advanceTimersByTimeAsync(600)
  editor.change('later')
  editor.retire()
  first.reject(new Error('offline'))
  await vi.runAllTimersAsync()
  expect(write).toHaveBeenCalledTimes(1)
})

test('a registry-triggered detail read advances a clean editor but preserves a dirty draft', async () => {
  const clean = setup()
  const dirty = setup()
  dirty.editor.change('mine')
  const newer = { version: 2, edit: 'theirs' }
  for (const { editor } of [clean, dirty]) editor.loaded(newer)
  expect(clean.editor.base).toEqual(newer)
  expect(clean.editor.draft).toBe('theirs')
  expect(dirty.editor.conflict).toBe(true)
  expect(dirty.editor.draft).toBe('mine')
  await vi.advanceTimersByTimeAsync(600)
  expect(dirty.write).not.toHaveBeenCalled()
})

test.each(['initial', 'newer'])(
  'a committed save with a lost response preserves %s',
  async (later) => {
    const { editor, write, store } = setup()
    const lost = Promise.withResolvers<never>()
    write.mockImplementationOnce((...args) => {
      store(...args)
      return lost.promise
    })
    expect(editor.unsaved).toBe(false)
    editor.change('submitted')
    expect(editor.unsaved).toBe(true)
    await vi.advanceTimersByTimeAsync(600)
    editor.change(later)
    editor.flush()
    expect(editor.unsaved).toBe(true)
    editor.loaded({ version: 2, edit: 'submitted' })
    lost.reject(new Error('connection lost after commit'))
    await vi.advanceTimersByTimeAsync(1800)
    expect(editor.conflict).toBe(false)
    expect(editor.draft).toBe(later)
    expect(editor.base).toEqual({ version: 3, edit: later })
    expect(editor.unsaved).toBe(false)
    expect(write.mock.calls[1]).toEqual(write.mock.calls[0])
    expect(write.mock.calls[2]?.[2]).not.toBe(write.mock.calls[0]?.[2])
  },
)

test('editing or refreshing cannot dismiss a conflict before the operator decides', async () => {
  const { editor, write, remoteEdit } = setup()
  editor.change('mine')
  remoteEdit('theirs')
  await vi.advanceTimersByTimeAsync(600)
  expect(editor.conflict).toBe(true)
  editor.change('initial')
  editor.loaded({ version: 2, edit: 'theirs' })
  expect(editor.draft).toBe('initial')
  expect(editor.conflict).toBe(true)
  await vi.advanceTimersByTimeAsync(600)
  expect(write).toHaveBeenCalledTimes(1)
  await editor.resolve(true)
  expect(await editor.settle()).toBe('saved')
  expect(editor.base).toEqual({ version: 2, edit: 'theirs' })
  expect(write).toHaveBeenCalledTimes(1)
})

test('a newer draft survives a failed in-flight write and saves on its unchanged base', async () => {
  const { editor, write } = setup()
  const first = Promise.withResolvers<'rejected'>()
  write.mockImplementationOnce(() => first.promise)
  editor.change('first')
  await vi.advanceTimersByTimeAsync(600)
  editor.change('newer')
  first.resolve('rejected')
  await vi.advanceTimersByTimeAsync(601)
  expect(editor.draft).toBe('newer')
  expect(editor.base).toEqual({ version: 2, edit: 'newer' })
  expect(write.mock.calls.map(([base, edit]) => [base, edit])).toEqual([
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
  expect(write.mock.calls.map(([base, edit]) => [base, edit])).toEqual([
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
  expect(write.mock.calls.map(([base, edit]) => [base, edit])).toEqual([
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
  expect(a.write.mock.calls.map(([base, edit]) => [base, edit])).toEqual([
    [1, 'draft A'],
    [2, 'draft A'],
  ])
  expect(b.write.mock.calls.map(([base, edit]) => [base, edit])).toEqual([[1, 'draft B']])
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
