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

test('keeps one retry budget across cleared text, resumed streaming and completion', async () => {
  const turn = { turnId: 'a', partialText: 'first' }
  const actor = { kind: 'agent' as const, agentId: 'agent', displayName: 'Agent' }
  const messages = [{ messageId: 'previous', turnId: 'previous-turn', actor }]
  const formatting = createWorkspaceFormatting(() => ({ messages, turns: [turn] }))
  await formatting.load()
  await vi.advanceTimersByTimeAsync(1_000)
  turn.partialText = ''
  await formatting.load()
  turn.partialText = 'resumed'
  await formatting.load()
  expect(loadStreamdown).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(loadStreamdown).toHaveBeenCalledTimes(3)
  messages.push({ messageId: 'completed', turnId: 'a', actor })
  turn.partialText = ''
  expect(formatting.proseId).toBe('a')
  await formatting.load()
  expect(loadStreamdown).toHaveBeenCalledTimes(3)
  await vi.advanceTimersByTimeAsync(60_000)
  await formatting.load()
  expect(loadStreamdown).toHaveBeenCalledTimes(5)
})

test('starts recovery for new prose after the last in-flight attempt fails', async () => {
  const turn = { turnId: 'a', partialText: 'first' }
  const formatting = createWorkspaceFormatting(() => ({ messages: [], turns: [turn] }))
  await formatting.load()
  await vi.advanceTimersByTimeAsync(6_000)
  const pending = Promise.withResolvers<void>()
  loadStreamdown.mockReturnValueOnce(pending.promise)
  await vi.advanceTimersByTimeAsync(8_000)
  turn.turnId = 'b'
  await formatting.load()
  expect(loadStreamdown).toHaveBeenCalledTimes(4)
  pending.reject(new Error('chunk unavailable'))
  await vi.advanceTimersByTimeAsync(0)
  expect(loadStreamdown).toHaveBeenCalledTimes(5)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(loadStreamdown).toHaveBeenCalledTimes(8)
})

test('ignores an import that resolves after disposal', async () => {
  const turns = [{ turnId: 'a', partialText: 'first' }]
  const formatting = createWorkspaceFormatting(() => ({ messages: [], turns }))
  const pending = Promise.withResolvers<() => void>()
  loadStreamdown.mockReturnValueOnce(pending.promise)
  const loading = formatting.load()
  formatting.dispose()
  pending.resolve(() => undefined)
  await loading
  expect(formatting.Streamdown).toBeUndefined()
})
