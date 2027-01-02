import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test'
import { createWorkspaceFormatting } from './workspace-formatting.svelte.js'

const loadStreamdown = vi.hoisted(() => vi.fn())
vi.mock('#entities/message/index.js', () => ({ loadStreamdown }))

beforeEach(() => {
  vi.useFakeTimers()
  loadStreamdown.mockReset().mockRejectedValue(new Error('chunk unavailable'))
})

afterEach(() => {
  vi.useRealTimers()
})

test('recovers formatting for streamed prose without a new message', async () => {
  const turn = { turnId: 'a', partialText: '' }
  const formatting = createWorkspaceFormatting(() => ({ messages: [], turns: [turn] }))
  expect(formatting.proseId).toBeUndefined()
  turn.partialText = 'first'
  expect(formatting.proseId).toBe('a')
  await formatting.load()
  const Streamdown = vi.fn()
  loadStreamdown.mockResolvedValueOnce(Streamdown)
  turn.partialText += ' delta'
  await vi.advanceTimersByTimeAsync(1_999)
  expect(loadStreamdown).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(1)
  expect(formatting.Streamdown).toBe(Streamdown)
})

test('stops retrying when the prose disappears', async () => {
  const turn = { turnId: 'a', partialText: 'first' }
  const formatting = createWorkspaceFormatting(() => ({ messages: [], turns: [turn] }))
  await formatting.load()
  turn.partialText = ''
  await vi.advanceTimersByTimeAsync(60_000)
  expect(loadStreamdown).toHaveBeenCalledOnce()
})

test('bounds automatic retries but allows a new reply to restart recovery', async () => {
  const turns = [{ turnId: 'a', partialText: 'first' }]
  const formatting = createWorkspaceFormatting(() => ({ messages: [], turns }))
  await formatting.load()
  await vi.advanceTimersByTimeAsync(120_000)
  expect(loadStreamdown).toHaveBeenCalledTimes(4)
  turns.push({ turnId: 'b', partialText: 'next' })
  expect(formatting.proseId).toBe('b')
  await formatting.load()
  expect(loadStreamdown).toHaveBeenCalledTimes(5)
  formatting.dispose()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(loadStreamdown).toHaveBeenCalledTimes(5)
})
