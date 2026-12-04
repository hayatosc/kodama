import { describe, expect, it } from 'vite-plus/test'
import { reasonOf } from './feedback.js'

describe('reasonOf', () => {
  it('reads the message of a command error, a query error body, and a plain error', () => {
    expect(reasonOf({ status: 400, body: { message: 'slug taken' } })).toBe('slug taken')
    expect(reasonOf({ status: 400, message: 'database unavailable' })).toBe('database unavailable')
    expect(reasonOf(new Error('offline'))).toBe('offline')
    expect(reasonOf('timeout')).toBe('timeout')
  })
})
