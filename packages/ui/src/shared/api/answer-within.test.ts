import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test'
import { answerWithin } from './answer-within.js'
import { formatFailureReason } from './failure.js'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

test('passes the answer or the refusal of the command on', async () => {
  await expect(answerWithin(Promise.resolve('sent'))).resolves.toBe('sent')
  await expect(answerWithin(Promise.reject(new Error('forbidden')))).rejects.toThrow('forbidden')
  expect(vi.getTimerCount()).toBe(0)
})

test('stops waiting for a command that never answers and says a repeat is safe', async () => {
  const waiting = answerWithin(new Promise<void>(() => {}), 1_000).catch(formatFailureReason)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(await waiting).toBe(
    'サーバーから応答がありません。もう一度操作しても、二重には実行されません。',
  )
})
