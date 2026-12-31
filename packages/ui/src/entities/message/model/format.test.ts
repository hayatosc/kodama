import { describe, expect, test } from 'vite-plus/test'
import { formatDuration, formatElapsed } from './format.js'

describe('formatDuration', () => {
  test('shows tenths under 10 seconds, whole seconds under a minute, then minutes', () => {
    expect(formatDuration(400)).toBe('0.4秒')
    expect(formatDuration(2_140)).toBe('2.1秒')
    expect(formatDuration(38_000)).toBe('38秒')
    expect(formatDuration(65_000)).toBe('1分5秒')
  })
})

describe('formatElapsed', () => {
  test('counts whole seconds', () => {
    expect(formatElapsed(0)).toBe('0秒')
    expect(formatElapsed(12_900)).toBe('12秒')
    expect(formatElapsed(600_000)).toBe('10分0秒')
    expect(formatElapsed(14_460_000)).toBe('4時間1分')
  })
})
