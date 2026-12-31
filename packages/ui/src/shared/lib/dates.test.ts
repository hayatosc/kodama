import { expect, test } from 'vite-plus/test'
import { calendarDaysBetween, formatDay, formatDayTime } from './dates.js'

test('counts calendar days, not 24-hour spans', () => {
  expect(calendarDaysBetween(new Date(2026, 10, 24, 23, 59), new Date(2026, 10, 25, 0, 1))).toBe(1)
  expect(calendarDaysBetween(new Date(2026, 10, 25, 0, 1), new Date(2026, 10, 25, 23, 59))).toBe(0)
  expect(calendarDaysBetween(new Date(2026, 2, 1), new Date(2026, 2, 31))).toBe(30)
})

test('writes a day without its year only within the year', () => {
  const now = new Date(2026, 11, 31, 12)
  expect(formatDay(new Date(2026, 10, 4), now)).toBe('11/4')
  expect(formatDay(new Date(2027, 0, 1), now)).toBe('2027/1/1')
  expect(formatDayTime(new Date(2026, 11, 2, 9, 5).getTime(), now)).toBe('12/2 09:05')
  expect(formatDayTime(new Date(2025, 11, 2, 23, 40), now)).toBe('2025/12/2 23:40')
})
