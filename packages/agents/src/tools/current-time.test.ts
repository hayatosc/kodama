import { expect, it } from 'vite-plus/test'
import { readTime } from './current-time.ts'

const now = Date.parse('2026-12-30T16:30:00+09:00')

it('tells holidays and counts working days from tomorrow in Japan', () => {
  const lines = readTime(
    {
      timezone: 'Asia/Tokyo',
      dates: ['2027-01-11', '2027-01-12', '2027-02-29'],
      count: { to: '2027-01-08' },
    },
    now,
  ).split('\n')
  expect(lines).toEqual([
    'Wed, 30 Dec 2026 16:30:00 +0900',
    expect.stringContaining('next month (来月) is 2027-01'),
    '2027-01-11: Monday (holiday in Japan: 成人の日)',
    '2027-01-12: Tuesday',
    '2027-02-29: not a date',
    '2026-12-31 to 2027-01-08: 9 days, 7 weekdays, 6 weekdays without holidays in Japan, 5 for the many companies that close from December 29 to January 3 (tell the user both)',
  ])
})

it('leaves the holidays of Japan out elsewhere and refuses what it cannot count', () => {
  const asked = (count: { from?: string; to: string }) =>
    readTime({ timezone: 'Europe/Paris', dates: ['2027-01-11'], count }, now)
      .split('\n')
      .slice(2)
  expect(asked({ from: '2027-01-11', to: '2027-01-15' })).toEqual([
    '2027-01-11: Monday',
    '2027-01-11 to 2027-01-15: 5 days, 5 weekdays',
  ])
  expect(asked({ to: '2026-12-01' })[1]).toContain('from before to')
  expect(asked({ to: 'Friday' })[1]).toContain('YYYY-MM-DD')
})
