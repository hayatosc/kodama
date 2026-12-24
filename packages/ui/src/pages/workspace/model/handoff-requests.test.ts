import { describe, expect, it } from 'vite-plus/test'
import { handoffRequestBatches } from './handoff-requests.js'

describe('handoff request batching', () => {
  it('keeps the 21st and 201st displayed requests in bounded batches', () => {
    const ids = Array.from({ length: 205 }, (_, index) => `request-${index + 1}`)
    const batches = handoffRequestBatches(ids)
    expect(batches.every((batch) => batch.length <= 20)).toBe(true)
    expect(batches.flat()).toEqual(ids)
    expect(batches[1]).toContain('request-21')
    expect(batches[10]).toContain('request-201')
    expect(new Set(batches.flat()).size).toBe(205)
  })
})
