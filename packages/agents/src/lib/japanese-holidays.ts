const DAY_MS = 86_400_000
/** The first year with today's set of holidays; earlier ones were moved for the Olympic Games. */
const FIRST_YEAR = 2022
/** The approximation of the equinoxes below holds until this year. */
const LAST_YEAR = 2099

const FIXED: Record<string, string> = {
  '01-01': '元日',
  '02-11': '建国記念の日',
  '02-23': '天皇誕生日',
  '04-29': '昭和の日',
  '05-03': '憲法記念日',
  '05-04': 'みどりの日',
  '05-05': 'こどもの日',
  '08-11': '山の日',
  '11-03': '文化の日',
  '11-23': '勤労感謝の日',
}

const MONDAYS = [
  { month: 1, week: 2, name: '成人の日' },
  { month: 7, week: 3, name: '海の日' },
  { month: 9, week: 3, name: '敬老の日' },
  { month: 10, week: 2, name: 'スポーツの日' },
]

const EQUINOXES = [
  { month: 3, day: 20.8431, name: '春分の日' },
  { month: 9, day: 23.2488, name: '秋分の日' },
]

function named(at: number): string | undefined {
  const date = new Date(at)
  const [year, month, day] = [date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate()]
  const monday = MONDAYS.find((one) => one.month === month && one.week === Math.ceil(day / 7))
  if (monday && date.getUTCDay() === 1) return monday.name
  const since = year - 1980
  const equinox = EQUINOXES.find(
    (one) =>
      one.month === month && day === Math.floor(one.day + 0.242194 * since - Math.floor(since / 4)),
  )
  return equinox?.name ?? FIXED[date.toISOString().slice(5, 10)]
}

/** A holiday on a Sunday moves to the next day that is none. */
function isSubstitute(at: number): boolean {
  let before = at - DAY_MS
  while (named(before)) {
    if (new Date(before).getUTCDay() === 0) return true
    before -= DAY_MS
  }
  return false
}

/** The name of the national holiday of Japan on a date written as `2027-01-11`. */
export function japaneseHoliday(date: string): string | undefined {
  const at = Date.parse(`${date}T00:00:00Z`)
  const year = Number(date.slice(0, 4))
  if (Number.isNaN(at) || year < FIRST_YEAR || year > LAST_YEAR) return undefined
  const name = named(at)
  if (name) return name
  if (isSubstitute(at)) return '振替休日'
  const isBetween = named(at - DAY_MS) && named(at + DAY_MS) && new Date(at).getUTCDay() !== 0
  return isBetween ? '国民の休日' : undefined
}

/** Neither a weekend nor a national holiday of Japan. */
export const isJapaneseWorkday = (date: string): boolean =>
  new Date(`${date}T00:00:00Z`).getUTCDay() % 6 !== 0 && japaneseHoliday(date) === undefined

export interface DayCount {
  days: number
  weekdays: number
  holidays: number
  yearEnd: number
}

/**
 * The days between two dates, both included. `holidays` are those of Japan on weekdays, and `yearEnd`
 * the other weekdays from December 29 to January 3, when many companies there close.
 */
export function countDays(from: string, to: string): DayCount {
  const count = { days: 0, weekdays: 0, holidays: 0, yearEnd: 0 }
  for (
    let at = Date.parse(`${from}T00:00:00Z`);
    at <= Date.parse(`${to}T00:00:00Z`);
    at += DAY_MS
  ) {
    count.days++
    if (new Date(at).getUTCDay() % 6 === 0) continue
    count.weekdays++
    const date = new Date(at).toISOString().slice(0, 10)
    if (japaneseHoliday(date)) count.holidays++
    else if (/-(?:12-(?:29|30|31)|01-0[1-3])$/.test(date)) count.yearEnd++
  }
  return count
}
