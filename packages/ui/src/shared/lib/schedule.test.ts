import { describe, expect, test } from 'vite-plus/test'
import { formatNextRun, formatRule } from './schedule.js'

const now = new Date(2026, 10, 25, 9, 30)

describe('formatRule', () => {
  const cron = (expression: string) =>
    formatRule({ kind: 'cron', start: 0, expression, timezone: 'Asia/Tokyo' }, 'Asia/Tokyo')

  test('describes common cron schedules while keeping complex expressions exact', () => {
    expect(cron('0 9 * * *')).toBe('毎日 09:00')
    expect(cron('30 8 * * 1-5')).toBe('平日 08:30')
    expect(cron('0 9 * * 0')).toBe('毎週日曜 09:00')
    expect(cron('0 9 * * 7')).toBe('毎週日曜 09:00')
    expect(cron('0 9 * * 1,3,5')).toBe('毎週月・水・金曜 09:00')
    expect(cron('* * * * *')).toBe('毎分')
    expect(cron('*/15 * * * *')).toBe('15分ごと')
    expect(cron('*/17 * * * *')).toBe('*/17 * * * *')
    expect(cron('0 * * * *')).toBe('毎時ちょうど')
    expect(cron('5 * * * *')).toBe('毎時5分')
    expect(cron('0 9 1 * *')).toBe('毎月1日 09:00')
    expect(cron('0 9 1 2 *')).toBe('0 9 1 2 *')
  })

  test('names a cron rule’s time zone when the device is elsewhere, keeping its own time', () => {
    const rule = {
      kind: 'cron' as const,
      start: 0,
      expression: '0 9 * * *',
      timezone: 'Asia/Tokyo',
    }
    expect(formatRule(rule, 'UTC')).toBe('毎日 09:00（Asia/Tokyo）')
  })

  test('writes intervals in their largest whole unit, and a one-time run with its date', () => {
    expect(formatRule({ kind: 'interval', start: 0, every: 90_000 })).toBe('90秒ごと')
    expect(formatRule({ kind: 'interval', start: 0, every: 30 * 60_000 })).toBe('30分ごと')
    expect(formatRule({ kind: 'interval', start: 0, every: 2 * 3_600_000 })).toBe('2時間ごと')
    expect(formatRule({ kind: 'interval', start: 0, every: 86_400_000 })).toBe('1日ごと')
    expect(formatRule({ kind: 'once', start: new Date(2026, 10, 7, 9, 0).getTime() })).toBe(
      '11/7 09:00 に1回',
    )
  })
})

describe('formatNextRun', () => {
  test('writes the time today, 明日 tomorrow, and the date after that', () => {
    expect(formatNextRun(new Date(2026, 10, 25, 23, 0).getTime(), now)).toBe('23:00')
    expect(formatNextRun(new Date(2026, 10, 26, 3, 0).getTime(), now)).toBe('明日 03:00')
    expect(formatNextRun(new Date(2026, 10, 28, 3, 5).getTime(), now)).toBe('11/28 03:05')
  })
})
