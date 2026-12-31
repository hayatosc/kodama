import { afterAll, beforeAll, describe, expect, test, vi } from 'vite-plus/test'
import { formatNextRun, formatRule } from './schedule.js'

beforeAll(() => vi.useFakeTimers({ now: new Date(2026, 11, 20), toFake: ['Date'] }))
afterAll(() => vi.useRealTimers())

const now = new Date(2026, 10, 25, 9, 30)

describe('formatRule', () => {
  const cron = (expression: string) =>
    formatRule({ kind: 'cron', start: 0, expression, timezone: 'Asia/Tokyo' }, 'Asia/Tokyo')

  test.each([
    ['skip_holidays', '毎月末日 17:00（祝日を除く）'],
    ['previous_workday', '毎月末日 17:00（土日祝なら前の営業日）'],
    ['next_workday', '毎月末日 17:00（土日祝なら次の営業日）'],
  ] as const)('tells what happens on days off: %s', (daysOff, words) => {
    const expression = '0 17 L * *'
    const timezone = 'Asia/Tokyo'
    expect(formatRule({ kind: 'cron', start: 0, expression, timezone, daysOff }, timezone)).toBe(
      words,
    )
  })

  test('describes common cron schedules in plain words', () => {
    expect(cron('0 9 * * *')).toBe('毎日 09:00')
    expect(cron('30 8 * * 1-5')).toBe('平日 08:30')
    expect(cron('0 9 * * 0')).toBe('毎週日曜 09:00')
    expect(cron('0 9 * * 7')).toBe('毎週日曜 09:00')
    expect(cron('0 9 * * 1,3,5')).toBe('毎週月・水・金曜 09:00')
    expect(cron('* * * * *')).toBe('毎分')
    expect(cron('*/15 * * * *')).toBe('15分ごと')
    expect(cron('0 * * * *')).toBe('毎時ちょうど')
    expect(cron('5 * * * *')).toBe('毎時5分')
    expect(cron('0 9 1 * *')).toBe('毎月1日 09:00')
    expect(cron('0 9 1 2 *')).toBe('毎年2月1日 09:00')
  })

  test.each([
    ['0 17 L * *', '毎月末日 17:00'],
    ['0 9 15,L * *', '毎月15日・末日 09:00'],
    ['0 17 28-31 * *', '毎月28〜31日 17:00'],
    ['0 10 * * 2#2', '毎月第2火曜 10:00'],
    ['0 10 * * 2#1,2#3', '毎月第1火曜・第3火曜 10:00'],
    ['0 18 * * 5L', '毎月最終金曜 18:00'],
    ['0 9 1 1,7 *', '毎年1月・7月の1日 09:00'],
    ['0 9 * 12 1-5', '毎年12月の平日 09:00'],
    ['0 9 * * 1-3', '毎週月・火・水曜 09:00'],
    ['0 9,18 * * *', '毎日 09:00・18:00'],
    ['0 9-17 * * 1-5', '平日 09:00〜17:00の1時間ごと'],
    ['*/30 9-17 * * 1-5', '平日 9時台〜17時台の30分ごと'],
    ['0 */2 * * *', '00:00から2時間ごと'],
    ['*/17 * * * *', '細かく指定した繰り返し（*/17 * * * *）'],
    ['0 9 */3 * *', '細かく指定した繰り返し（0 9 */3 * *）'],
    ['0 9 * */2 *', '細かく指定した繰り返し（0 9 * */2 *）'],
  ])('describes %s, keeping the expression only when words cannot say it', (expression, words) => {
    expect(cron(expression)).toBe(words)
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
