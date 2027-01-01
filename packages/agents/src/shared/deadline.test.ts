import { describe, expect, it } from 'vite-plus/test'
import { settledWithin } from './deadline.ts'

describe('settledWithin', () => {
  it('waits for every promise, rejected ones included', async () => {
    expect(await settledWithin([Promise.resolve(1), Promise.reject(new Error('x'))], 1_000)).toBe(
      true,
    )
    expect(await settledWithin([], 1_000)).toBe(true)
  })

  it('gives up on a promise that does not settle in time', async () => {
    expect(await settledWithin([new Promise(() => {})], 10)).toBe(false)
  })
})
