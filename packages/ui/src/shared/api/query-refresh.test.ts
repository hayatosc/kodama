import { expect, test, vi } from 'vite-plus/test'
import { createQueryRefresh, readAgain } from './query-refresh.js'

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
  expect(reads.refresh('one')).toBe(done)
  expect(reads.refresh('one')).toBe(done)
  await reads.refresh('two')
  expect(refresh).toHaveBeenCalledTimes(2)
  expect(reads.pending('one')).toBe(true)
  expect(reads.pending('two')).toBe(false)
  forward.resolve()
  await started.promise
  expect(reads.pending('one')).toBe(true)
  committed.resolve()
  await done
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

test('readAgain does not reject when the read fails, leaving the failure on the query', async () => {
  const refresh = vi.fn(() => Promise.reject(new Error('503')))
  await expect(readAgain({ refresh })).resolves.toBeUndefined()
  expect(refresh).toHaveBeenCalledOnce()
})
