/** Replay IDs survive uncertain and interleaved registration outcomes. @module */
import { expect, test } from 'vite-plus/test'
import { createRegistrationIds } from './registration-ids.js'

test('only a confirmed submission retires its matching retry identity', async () => {
  const attempt = createRegistrationIds()
  const a = await attempt('provider-a', 'first-input')
  const b = await attempt('provider-b', 'first-input')
  const changed = await attempt('provider-a', 'other-input')
  expect(b.requestId).not.toBe(a.requestId)
  expect(changed.requestId).not.toBe(a.requestId)
  b.done()
  expect((await attempt('provider-a', ' first-input ')).requestId).toBe(a.requestId)
  a.done()
  const next = await attempt('provider-a', 'first-input')
  expect(next.requestId).not.toBe(a.requestId)
  a.done()
  expect((await attempt('provider-a', 'first-input')).requestId).toBe(next.requestId)
})
