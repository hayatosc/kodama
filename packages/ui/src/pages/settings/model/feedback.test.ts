import { describe, expect, it, vi } from 'vite-plus/test'
import { readAgain, reasonOf } from './feedback.js'

describe('reasonOf', () => {
  it('reads the message of a command error, a query error body, and a plain error', () => {
    expect(reasonOf({ status: 400, body: { message: 'slug taken' } })).toBe('slug taken')
    expect(reasonOf({ status: 400, message: 'database unavailable' })).toBe('database unavailable')
    expect(reasonOf(new Error('offline'))).toBe('offline')
    expect(reasonOf('timeout')).toBe('timeout')
  })
})

describe('readAgain', () => {
  it('does not reject when the read fails again, leaving the failure on the query', async () => {
    const refresh = vi.fn(() => Promise.reject(new Error('503')))
    await expect(readAgain({ refresh })).resolves.toBeUndefined()
    expect(refresh).toHaveBeenCalledOnce()
  })
})
