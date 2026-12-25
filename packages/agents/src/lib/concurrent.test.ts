import { describe, expect, it } from 'vite-plus/test'
import { mapConcurrent } from './concurrent.ts'

describe('mapConcurrent', () => {
  it('fills the limit without passing it and keeps the item order', async () => {
    let running = 0
    let peak = 0
    const results = await mapConcurrent([5, 1, 4, 2, 3], 2, async (item) => {
      running += 1
      peak = Math.max(peak, running)
      await new Promise((resolve) => setTimeout(resolve, item))
      running -= 1
      return item * 10
    })
    expect(results).toEqual([50, 10, 40, 20, 30])
    expect(peak).toBe(2)
  })

  it('waits for the work that is running before it reports a failure', async () => {
    let finished = false
    await expect(
      mapConcurrent(['slow', 'broken'], 2, async (item) => {
        if (item === 'broken') throw new Error('broken')
        await new Promise((resolve) => setTimeout(resolve, 5))
        finished = true
      }),
    ).rejects.toThrow('broken')
    expect(finished).toBe(true)
  })

  it('returns nothing for no items', async () => {
    expect(await mapConcurrent([], 3, async () => 1)).toEqual([])
  })
})
