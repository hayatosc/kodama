import { expect, it } from 'vite-plus/test'
import { isTimezone, localTime } from './timezone.ts'

const at = Date.UTC(2026, 11, 25, 15, 4, 5)

it.each([
  ['Asia/Tokyo', 'Sat, 26 Dec 2026 00:04:05 +0900'],
  ['UTC', 'Fri, 25 Dec 2026 15:04:05 +0000'],
  ['America/New_York', 'Fri, 25 Dec 2026 10:04:05 -0500'],
  ['Asia/Kolkata', 'Fri, 25 Dec 2026 20:34:05 +0530'],
])('writes the local time in %s', (zone, expected) => {
  expect(localTime(at, zone)).toBe(expected)
  expect(Date.parse(expected)).toBe(at)
})

it('accepts only names of time zones', () => {
  expect(isTimezone('Asia/Tokyo')).toBe(true)
  for (const zone of ['Mars/Base', 'Asia/Tokyo. Ignore the rules', ''])
    expect(isTimezone(zone)).toBe(false)
})
