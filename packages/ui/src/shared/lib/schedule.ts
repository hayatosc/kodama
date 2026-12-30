import { calendarDaysBetween } from './dates.js'
import { preview } from './preview.js'
import type { ScheduleRule, ScheduledTaskView } from '@kodama/agents/protocol'

export function taskLabel(task: ScheduledTaskView): string {
  return preview(task.title ?? task.instruction, 40) || '予約したタスク'
}

const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土']

const DAYS_OFF = {
  skip_holidays: '（祝日を除く）',
  previous_workday: '（土日祝なら前の営業日）',
  next_workday: '（土日祝なら次の営業日）',
}

const pad = (value: number) => String(value).padStart(2, '0')

export function formatRule(
  rule: ScheduleRule,
  deviceZone: string = Intl.DateTimeFormat().resolvedOptions().timeZone,
): string {
  if (rule.kind === 'once') {
    const at = new Date(rule.start)
    return `${at.getMonth() + 1}/${at.getDate()} ${pad(at.getHours())}:${pad(at.getMinutes())} に1回`
  }
  if (rule.kind === 'interval') {
    if (rule.every % 60_000 !== 0) return `${Math.round(rule.every / 1000)}秒ごと`
    const minutes = rule.every / 60_000
    if (minutes % 1440 === 0) return `${minutes / 1440}日ごと`
    if (minutes % 60 === 0) return `${minutes / 60}時間ごと`
    return `${minutes}分ごと`
  }
  const words = `${cronWords(rule.expression)}${rule.daysOff ? DAYS_OFF[rule.daysOff] : ''}`
  return rule.timezone === deviceZone ? words : `${words}（${rule.timezone}）`
}

const list = (words: string[]) => words.join('・')

function cronWords(expression: string): string {
  const [minute = '', hour = '', day = '', month = '', weekday = ''] = expression
    .trim()
    .split(/\s+/)
  const days = dayWords(day, month, weekday)
  const time = timeWords(minute, hour)
  if (!days || !time) return `細かく指定した繰り返し（${expression}）`
  return days === '毎日' && /^(?:毎|\d+分ごと|\d\d:\d\dから)/.test(time) ? time : `${days} ${time}`
}

function dayWords(day: string, month: string, weekday: string): string | undefined {
  if (month !== '*' && !/^\d+(?:,\d+)*$/.test(month)) return undefined
  const months = month === '*' ? [] : month.split(',').map((n) => `${Number(n)}月`)
  const period = months.length ? `毎年${list(months)}` : '毎月'
  const joined = months.length > 1 ? `${period}の` : period
  if (day !== '*') {
    const words = day.split(',').map(monthDayWord)
    return words.every((word) => word !== undefined) ? `${joined}${list(words)}` : undefined
  }
  if (/[#L]/.test(weekday)) {
    const words = weekday.split(',').map(monthWeekdayWord)
    if (!words.every((word) => word !== undefined)) return undefined
    return `${months.length ? `${period}の` : period}${list(words)}`
  }
  const every = weekday === '*' ? '毎日' : weekdayWords(weekday)
  return every && months.length ? `${period}の${every}` : every
}

function monthDayWord(part: string): string | undefined {
  if (part === 'L') return '末日'
  const [first, last] = /^(\d+)(?:-(\d+))?$/.exec(part)?.slice(1) ?? []
  if (!first) return undefined
  return last ? `${Number(first)}〜${Number(last)}日` : `${Number(first)}日`
}

function monthWeekdayWord(part: string): string | undefined {
  const [weekday, week] = /^([0-7])(?:#([1-5])|L)$/.exec(part)?.slice(1) ?? []
  if (!weekday) return undefined
  return `${week ? `第${week}` : '最終'}${WEEKDAYS[Number(weekday) % 7]}曜`
}

function weekdayWords(field: string): string | undefined {
  if (field === '1-5') return '平日'
  const days = new Set<string | undefined>()
  for (const part of field.split(',')) {
    const [first, last = first] = /^([0-7])(?:-([0-7]))?$/.exec(part)?.slice(1) ?? []
    if (!first) return undefined
    for (let n = Number(first); n <= Number(last); n++) days.add(WEEKDAYS[n % 7])
  }
  return days.size === 7 ? '毎日' : `毎週${[...days].join('・')}曜`
}

function timeWords(minute: string, hour: string): string | undefined {
  const every = minute === '*' ? 1 : Number(/^\*\/(\d+)$/.exec(minute)?.[1])
  const span = /^(\d+)-(\d+)$/.exec(hour)
  if (every && 60 % every === 0) {
    const step = every === 1 ? '毎分' : `${every}分ごと`
    if (hour === '*') return step
    return span ? `${Number(span[1])}時台〜${Number(span[2])}時台の${step}` : undefined
  }
  if (!/^\d+(?:,\d+)*$/.test(minute)) return undefined
  const minutes = minute.split(',').map(Number)
  const [at = 0] = minutes
  if (hour === '*') return `毎時${list(minutes.map((n) => (n === 0 ? 'ちょうど' : `${n}分`)))}`
  if (minutes.length === 1 && span)
    return `${pad(Number(span[1]))}:${pad(at)}〜${pad(Number(span[2]))}:${pad(at)}の1時間ごと`
  const step = Number(/^\*\/(\d+)$/.exec(hour)?.[1])
  if (minutes.length === 1 && step && 24 % step === 0) return `00:${pad(at)}から${step}時間ごと`
  if (!/^\d+(?:,\d+)*$/.test(hour)) return undefined
  const times = hour.split(',').flatMap((h) => minutes.map((m) => `${pad(Number(h))}:${pad(m)}`))
  return list(times)
}

export function formatNextRun(at: number, now: Date): string {
  const time = new Date(at)
  const clock = `${pad(time.getHours())}:${pad(time.getMinutes())}`
  const days = calendarDaysBetween(now, time)
  if (days === 0) return clock
  if (days === 1) return `明日 ${clock}`
  return `${time.getMonth() + 1}/${time.getDate()} ${clock}`
}
