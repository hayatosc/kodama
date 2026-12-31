import { expect, test, vi } from 'vite-plus/test'
import { createQueryRefresh } from './query-refresh.js'

test('coalesces revisions of one key into a trailing read, without blocking another key', async () => {
  const forward = Promise.withResolvers<void>()
  const committed = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  const refresh = vi
    .fn(() => Promise.resolve())
    .mockImplementationOnce(() => forward.promise)
    .mockImplementationOnce(() => Promise.resolve())
    .mockImplementationOnce(() => {
      started.resolve()
      return committed.promise
    })
  const initial = Promise.resolve()
  const reads = createQueryRefresh<string>(() => ({
    loading: false,
    refresh,
    catch: initial.catch.bind(initial),
  }))
  const done = reads.refresh('one')
  const joined = reads.refresh('one')
  expect(reads.refresh('one')).toBe(joined)
  await reads.refresh('two')
  expect(refresh).toHaveBeenCalledTimes(2)
  expect(reads.pending('one')).toBe(true)
  expect(reads.pending('two')).toBe(false)
  forward.resolve()
  await started.promise
  expect(reads.pending('one')).toBe(true)
  await done
  committed.resolve()
  await joined
  expect(reads.pending('one')).toBe(false)
  expect(refresh).toHaveBeenCalledTimes(3)
})

test('waits for an initial render read, even if it fails, then reads once after the last commit', async () => {
  const initial = Promise.withResolvers<void>()
  const refresh = vi.fn().mockRejectedValue(new Error('unavailable'))
  const reads = createQueryRefresh(() => ({
    loading: true,
    refresh,
    catch: initial.promise.catch.bind(initial.promise),
  }))
  const done = reads.refresh()
  expect(reads.refresh()).toBe(done)
  expect(refresh).not.toHaveBeenCalled()
  initial.reject(new Error('unavailable'))
  await done
  expect(refresh).toHaveBeenCalledOnce()
  expect(reads.pending()).toBe(false)
})

test('a caller waits only for the read that follows its call, however many come later', async () => {
  const gates = Array.from({ length: 3 }, () => Promise.withResolvers<void>())
  let started = 0
  const initial = Promise.resolve()
  const reads = createQueryRefresh(() => ({
    loading: false,
    refresh: () => gates[started++]?.promise ?? Promise.resolve(),
    catch: initial.catch.bind(initial),
  }))
  const first = reads.refresh()
  const sender = reads.refresh()
  gates[0]?.resolve()
  await first
  expect(started).toBe(2)
  const later = reads.refresh()
  gates[1]?.resolve()
  await sender
  expect(started).toBe(3)
  expect(reads.pending()).toBe(true)
  gates[2]?.resolve()
  await later
  expect(reads.pending()).toBe(false)
})

test('does not wait for ever on a read that hangs', async () => {
  vi.useFakeTimers()
  try {
    const hung = new Promise<void>(() => undefined)
    const refresh = vi.fn(() => Promise.resolve()).mockReturnValueOnce(hung)
    const reads = createQueryRefresh(() => ({ loading: true, refresh, catch: () => hung }))
    const first = reads.refresh()
    const second = reads.refresh()
    await vi.advanceTimersByTimeAsync(40_000)
    await first
    await second
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(reads.pending()).toBe(false)
  } finally {
    vi.useRealTimers()
  }
})
