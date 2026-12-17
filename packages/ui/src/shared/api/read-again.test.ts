import { describe, expect, it, vi } from 'vite-plus/test'
import { readAgain } from './read-again.js'

describe('readAgain', () => {
  it('does not reject when the read fails, leaving the failure on the query', async () => {
    const refresh = vi.fn(() => Promise.reject(new Error('503')))
    await expect(readAgain({ refresh })).resolves.toBeUndefined()
    expect(refresh).toHaveBeenCalledOnce()
  })
})
