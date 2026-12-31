import { describe, expect, it, vi } from 'vite-plus/test'
import { createRepeatable, requestIds } from './request-ids.js'

describe('requestIds', () => {
  it('retains each unresolved ID until its own confirmation or explicit discard', () => {
    let next = 0
    const ids = requestIds(() => `id-${++next}`)
    expect(ids.for({ name: 'a' })).toBe('id-1')
    expect(ids.for({ name: 'a' })).toBe('id-1')
    expect(ids.for({ name: 'b' })).toBe('id-2')
    expect(ids.for({ name: 'a' })).toBe('id-1')
    ids.done({ name: 'b' })
    expect(ids.for({ name: 'a' })).toBe('id-1')
    expect(ids.for({ name: 'b' })).toBe('id-3')
    ids.discard()
    expect(ids.for({ name: 'a' })).toBe('id-4')
  })
})

describe('createRepeatable', () => {
  it('repeats a lost command under its ID and starts afresh after a success', async () => {
    let next = 0
    const run = createRepeatable(requestIds(() => `id-${++next}`))
    const command = vi.fn((_id: string) => Promise.resolve('done'))
    command.mockRejectedValueOnce(new Error('no_answer'))
    await expect(run(['archive'], command)).rejects.toThrow('no_answer')
    await run(['archive'], command)
    await run(['restore'], command)
    await run(['archive'], command)
    expect(command.mock.calls.map(([id]) => id)).toEqual(['id-1', 'id-1', 'id-2', 'id-3'])
  })
})
