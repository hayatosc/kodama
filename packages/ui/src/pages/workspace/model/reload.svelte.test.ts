import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test'
import { createSettingsReload } from './reload.svelte.js'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

test('retries a failed reload while the agent stays shown, and unlocks after', async () => {
  const read = vi.fn<(agentId: string) => Promise<unknown>>(async () => undefined)
  read.mockRejectedValueOnce(new Error('503'))
  const onfail = vi.fn()
  const reload = createSettingsReload(read, () => 'a', onfail)
  reload.reload('a')
  expect(reload.locked('a')).toBe(true)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(read).toHaveBeenCalledTimes(2)
  expect(onfail).toHaveBeenCalledOnce()
  expect(reload.locked('a')).toBe(false)
})

test('stops retrying an agent that is no longer shown, such as one just deleted', async () => {
  const read = vi.fn<(agentId: string) => Promise<unknown>>(async () => {
    throw new Error('Unknown agent')
  })
  let shown = 'a'
  const reload = createSettingsReload(read, () => shown, vi.fn())
  reload.reload('a')
  await vi.advanceTimersByTimeAsync(0)
  shown = 'b'
  await vi.advanceTimersByTimeAsync(10 * 60_000)
  expect(read).toHaveBeenCalledOnce()
  expect(reload.locked('a')).toBe(false)
  expect(reload.locked('b')).toBe(false)
})

test('a late reload for an off-screen agent cannot cancel the shown agent’s recovery', async () => {
  const recovery = Promise.withResolvers<void>()
  const read = vi
    .fn<(agentId: string) => Promise<void>>()
    .mockRejectedValueOnce(new Error('503'))
    .mockRejectedValueOnce(new Error('off-screen'))
    .mockReturnValueOnce(recovery.promise)
  const onfail = vi.fn()
  const reload = createSettingsReload(read, () => 'b', onfail)
  reload.reload('b')
  await vi.advanceTimersByTimeAsync(0)
  reload.reload('a')
  await vi.advanceTimersByTimeAsync(60_000)
  expect(read.mock.calls).toEqual([['b'], ['a'], ['b']])
  expect(reload.locked('b')).toBe(true)
  expect(onfail).toHaveBeenCalledOnce()
  recovery.resolve()
  await recovery.promise
  expect(reload.locked('b')).toBe(false)
})
