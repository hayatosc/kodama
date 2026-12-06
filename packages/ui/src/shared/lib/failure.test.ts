import { describe, expect, it } from 'vite-plus/test'
import { reasonOf } from './failure.js'

describe('reasonOf', () => {
  it("reads a remote command's HttpError by its body, not as JSON", () => {
    const thrown = {
      status: 409,
      body: { message: 'No active credential' },
      toString: () => '{"message":"No active credential"}',
    }
    expect(reasonOf(thrown)).toBe('No active credential')
  })

  it("reads a query's error body and a plain Error", () => {
    expect(reasonOf({ message: 'Agent not found' })).toBe('Agent not found')
    expect(reasonOf({ status: 400, message: 'database unavailable' })).toBe('database unavailable')
    expect(reasonOf(new Error('offline'))).toBe('offline')
    expect(reasonOf('boom')).toBe('boom')
  })
})
