import { expect, it } from 'vite-plus/test'
import { countDays, japaneseHoliday } from './japanese-holidays.ts'

function holidaysOf(year: number) {
  const found: string[] = []
  for (let at = Date.UTC(year, 0, 1); at < Date.UTC(year + 1, 0, 1); at += 86_400_000) {
    const date = new Date(at).toISOString().slice(0, 10)
    const name = japaneseHoliday(date)
    if (name) found.push(`${date.slice(5)} ${name}`)
  }
  return found
}

it('knows the holidays of a year with a day between two others', () => {
  expect(holidaysOf(2026)).toEqual([
    '01-01 元日',
    '01-12 成人の日',
    '02-11 建国記念の日',
    '02-23 天皇誕生日',
    '03-20 春分の日',
    '04-29 昭和の日',
    '05-03 憲法記念日',
    '05-04 みどりの日',
    '05-05 こどもの日',
    '05-06 振替休日',
    '07-20 海の日',
    '08-11 山の日',
    '09-21 敬老の日',
    '09-22 国民の休日',
    '09-23 秋分の日',
    '10-12 スポーツの日',
    '11-03 文化の日',
    '11-23 勤労感謝の日',
  ])
})

it('moves a holiday on a Sunday to the next day', () => {
  expect(holidaysOf(2027)).toContain('03-22 振替休日')
  expect(holidaysOf(2027)).toContain('03-21 春分の日')
  expect(holidaysOf(2024)).toContain('08-12 振替休日')
  expect(japaneseHoliday('2019-05-01')).toBeUndefined()
  expect(japaneseHoliday('tomorrow')).toBeUndefined()
})

it('counts days, weekdays and the holidays on them', () => {
  expect(countDays('2026-12-31', '2027-01-08')).toEqual({
    days: 9,
    weekdays: 7,
    holidays: 1,
    yearEnd: 1,
  })
  expect(countDays('2027-01-09', '2027-01-08')).toEqual({
    days: 0,
    weekdays: 0,
    holidays: 0,
    yearEnd: 0,
  })
})
