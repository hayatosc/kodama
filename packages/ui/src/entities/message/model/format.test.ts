import { describe, expect, test } from 'vite-plus/test'
import { formatDuration, formatElapsed } from './format.js'

describe('formatDuration', () => {
  test('shows tenths under 10 seconds, whole seconds under a minute, then minutes', () => {
    expect(formatDuration(400)).toBe('0.4s')
    expect(formatDuration(2_140)).toBe('2.1s')
    expect(formatDuration(38_000)).toBe('38s')
    expect(formatDuration(65_000)).toBe('1m 05s')
  })
})

describe('formatElapsed', () => {
  test('counts whole seconds', () => {
    expect(formatElapsed(0)).toBe('0s')
    expect(formatElapsed(12_900)).toBe('12s')
    expect(formatElapsed(600_000)).toBe('10m 00s')
  })
})
