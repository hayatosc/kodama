import { describe, expect, it } from 'vite-plus/test'
import { attempt } from './attempt.server.js'

describe('attempt', () => {
  it('returns the result of a successful call', async () => {
    await expect(attempt(async () => 'ok')).resolves.toBe('ok')
  })

  it('keeps the reason of a refusal and of an unknown outcome', async () => {
    await expect(
      attempt(async () => {
        throw new Error('agent_unavailable: a is paused')
      }),
    ).rejects.toMatchObject({ status: 400, body: { message: 'agent_unavailable: a is paused' } })
    await expect(
      attempt(async () => {
        throw new Error('Network connection lost.')
      }),
    ).rejects.toMatchObject({ status: 502, body: { message: 'Network connection lost.' } })
  })
})
