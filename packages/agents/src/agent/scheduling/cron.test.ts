import { describe, expect, it } from 'vite-plus/test'
import { cronTime, type DaysOff, parseCron, validateCronZone } from './cron.ts'

function search(
  expression: string,
  lower: string,
  upper: string,
  forward = true,
  timezone = 'UTC',
) {
  return cronTime(expression, timezone, Date.parse(lower), Date.parse(upper), forward)
}

describe('cron grammar', () => {
  it('expands lists, ranges, wildcard steps and start-to-maximum steps', () => {
    expect(parseCron('5/20 9-17/4 * 1,6-8 0,7')).toEqual({
      minutes: [5, 25, 45],
      hours: [9, 13, 17],
      days: Array.from({ length: 31 }, (_, i) => i + 1),
      months: [1, 6, 7, 8],
      lastDay: false,
      weekdays: [0],
      monthWeekdays: [],
    })
    expect(parseCron('*/15 0 * * 5-7').minutes).toEqual([0, 15, 30, 45])
    expect(parseCron('0 0 * * 5-7').weekdays).toEqual([0, 5, 6])
    expect(parseCron('0,0,1-2 0 * * *').minutes).toEqual([0, 1, 2])
  })

  it.each([
    '60 * * * *',
    '* 24 * * *',
    '* * 0 * *',
    '* * 32 * *',
    '* * * 0 *',
    '* * * 13 *',
    '* * * * 8',
    '*/0 * * * *',
    '*/-2 * * * *',
    '5-3 * * * *',
    '1-2-3 * * * *',
    '1,,2 * * * *',
    '1/2/3 * * * *',
    '1.5 * * * *',
    '+1 * * * *',
    '* * * * MON',
    '@daily',
    '0 0 0 * * *',
    '0 0 1 * 1',
    '0 0 */1 * */1',
    '0 0 L-1 * *',
    '0 0 L/2 * *',
    '0 0 * L *',
    '0 0 * * L',
    '0 0 * * 1#0',
    '0 0 * * 1#6',
    '0 0 * * 8#1',
    '0 0 L * 1',
    '0 0 1 * 1#2',
    '0 0 1W * *',
    '*/99999999999999999999 * * * *',
    '',
  ])('rejects invalid or unsupported expression %s', (expression) => {
    expect(() => parseCron(expression)).toThrow('schedule_cron')
  })

  it.each([
    ['0 17 L * *', ['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30']],
    ['0 17 15,L * *', ['2027-01-15', '2027-01-31', '2027-02-15', '2027-02-28']],
    ['0 17 L 2 *', ['2027-02-28', '2028-02-29', '2029-02-28']],
    ['0 17 * * 2#2', ['2027-01-12', '2027-02-09', '2027-03-09', '2027-04-13']],
    ['0 17 * * 5L', ['2027-01-29', '2027-02-26', '2027-03-26', '2027-04-30']],
    ['0 17 * * 7#1,1#5', ['2027-01-03', '2027-02-07', '2027-03-07', '2027-03-29']],
  ])('finds the days of a month for %s in both directions', (expression, dates) => {
    const zone = 'Asia/Tokyo'
    const at = dates.map((date) => Date.parse(`${date}T17:00:00+09:00`))
    const found: number[] = []
    let lower = Date.parse('2027-01-01T00:00:00+09:00')
    for (const _ of at) {
      const next = cronTime(expression, zone, lower, Infinity, true)
      if (next === undefined) break
      found.push(next)
      lower = next + 1
    }
    expect(found).toEqual(at)
    for (const [i, time] of at.entries())
      expect(cronTime(expression, zone, at[0] ?? 0, (at[i + 1] ?? time + 1) - 1, false)).toBe(time)
  })

  it('accepts named IANA zones but not fixed offsets or unknown zones', () => {
    for (const zone of ['UTC', 'Asia/Tokyo', 'America/New_York', 'Etc/GMT+9'])
      expect(() => validateCronZone(zone)).not.toThrow()
    for (const zone of [
      '',
      'Z',
      '+09:00',
      '-0500',
      'Not/A_Zone',
      '2026-01-01T00:00+09:00',
      '2026-01-01T00:00:00Z[UTC]',
    ])
      expect(() => validateCronZone(zone)).toThrow('schedule_timezone')
  })
})

describe('bounded calendar search', () => {
  it('honors inclusive bounds and reverses steps correctly', () => {
    expect(search('*/15 9-17 * * 1-5', '2026-01-02T17:44:59Z', '2026-01-05T09:00:00Z')).toBe(
      Date.parse('2026-01-02T17:45:00Z'),
    )
    expect(
      search('*/15 9-17 * * 1-5', '2026-01-02T17:45:00.001Z', '2026-01-05T09:00:00Z', false),
    ).toBe(Date.parse('2026-01-05T09:00:00Z'))
    expect(
      search('* * * * *', '2026-01-01T12:00:00.001Z', '2026-01-01T12:00:59.999Z'),
    ).toBeUndefined()
    expect(
      search('* * * * *', '2026-01-01T12:00:00.001Z', '2026-01-01T12:00:59.999Z', false),
    ).toBeUndefined()
  })

  it('finds leap dates across the non-leap century and bounds impossible calendars', () => {
    expect(search('0 0 29 2 *', '2096-03-01T00:00:00Z', '2105-01-01T00:00:00Z')).toBe(
      Date.parse('2104-02-29T00:00:00Z'),
    )
    expect(search('0 0 29 2 *', '2095-01-01T00:00:00Z', '2104-02-28T23:59:59Z', false)).toBe(
      Date.parse('2096-02-29T00:00:00Z'),
    )
    expect(search('0 0 30 2 *', '2026-01-01T00:00:00Z', '9999-01-01T00:00:00Z')).toBeUndefined()
  })

  it('handles overlap queries whose local time precedes an already elapsed first occurrence', () => {
    expect(
      search(
        '* 1 * * *',
        '2026-11-01T00:00:00Z',
        '2026-11-01T06:15:00Z',
        false,
        'America/New_York',
      ),
    ).toBe(Date.parse('2026-11-01T05:59:00Z'))
    expect(
      search('* 1 * * *', '2026-11-01T06:15:00Z', '2026-11-02T07:00:00Z', true, 'America/New_York'),
    ).toBe(Date.parse('2026-11-02T06:00:00Z'))
  })

  it('handles half-hour DST transitions and skips missing wall times in reverse too', () => {
    expect(
      search(
        '45 1 * * *',
        '2026-04-04T14:45:00.001Z',
        '2026-04-06T00:00:00Z',
        true,
        'Australia/Lord_Howe',
      ),
    ).toBe(Date.parse('2026-04-05T15:15:00Z'))
    expect(
      search(
        '45 1 * * *',
        '2026-04-04T00:00:00Z',
        '2026-04-04T15:30:00Z',
        false,
        'Australia/Lord_Howe',
      ),
    ).toBe(Date.parse('2026-04-04T14:45:00Z'))
    expect(
      search(
        '15 2 * * *',
        '2026-10-02T16:00:00Z',
        '2026-10-05T00:00:00Z',
        true,
        'Australia/Lord_Howe',
      ),
    ).toBe(Date.parse('2026-10-04T15:15:00Z'))
    expect(
      search(
        '30 2 * * *',
        '2026-03-06T00:00:00Z',
        '2026-03-08T08:00:00Z',
        false,
        'America/New_York',
      ),
    ).toBe(Date.parse('2026-03-07T07:30:00Z'))
  })
})

it('leaves out holidays, or moves runs on days off to a workday, in both directions', () => {
  const at = (date: string) => Date.parse(`${date}T08:30:00+09:00`)
  const next = (days: string, daysOff: DaysOff, from: string) =>
    cronTime(`30 8 ${days}`, 'Asia/Tokyo', at(from), Infinity, true, daysOff)
  const latest = (days: string, daysOff: DaysOff, to: string) =>
    cronTime(`30 8 ${days}`, 'Asia/Tokyo', 0, at(to), false, daysOff)
  expect(next('* * 1-5', 'skip_holidays', '2026-09-19')).toBe(at('2026-09-24'))
  expect(latest('* * 1-5', 'skip_holidays', '2026-09-23')).toBe(at('2026-09-18'))
  expect(next('L * *', 'previous_workday', '2027-01-01')).toBe(at('2027-01-29'))
  expect(next('L * *', 'previous_workday', '2027-01-30')).toBe(at('2027-02-26'))
  expect(latest('L * *', 'previous_workday', '2027-02-20')).toBe(at('2027-01-29'))
  expect(next('1 * *', 'next_workday', '2027-01-01')).toBe(at('2027-01-04'))
  expect(next('10 * *', 'next_workday', '2027-01-05')).toBe(at('2027-01-12'))
  expect(next('15 * *', 'next_workday', '2027-01-05')).toBe(at('2027-01-15'))
})
