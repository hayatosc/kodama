import { calendarDaysBetween } from './dates.js'
import { preview } from './preview.js'
import type { ScheduleRule, ScheduledTaskView } from '@kodama/agents/protocol'

export function taskLabel(task: ScheduledTaskView): string {
  return preview(task.title ?? task.instruction, 40) || '予約したタスク'
}

const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土']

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
  const words = cronWords(rule.expression)
  return rule.timezone === deviceZone ? words : `${words}（${rule.timezone}）`
}

function cronWords(expression: string): string {
  const [minute = '', hour = '', day = '', month, weekday = ''] = expression.trim().split(/\s+/)
  if (month !== '*') return expression
  if (day === '*' && weekday === '*' && hour === '*') {
    if (minute === '*' || minute === '*/1') return '毎分'
    const step = Number(/^\*\/(\d+)$/.exec(minute)?.[1])
    if (step && 60 % step === 0) return `${step}分ごと`
    if (/^\d+$/.test(minute))
      return Number(minute) === 0 ? '毎時ちょうど' : `毎時${Number(minute)}分`
  }
  if (!/^\d+$/.test(minute) || !/^\d+$/.test(hour)) return expression
  const time = `${pad(Number(hour))}:${pad(Number(minute))}`
  if (weekday === '*' && /^\d+$/.test(day)) return `毎月${Number(day)}日 ${time}`
  if (day !== '*') return expression
  if (weekday === '*') return `毎日 ${time}`
  if (weekday === '1-5') return `平日 ${time}`
  if (/^[0-7](?:,[0-7])*$/.test(weekday)) {
    const days = new Set(weekday.split(',').map((n) => WEEKDAYS[Number(n) % 7]))
    return `毎週${[...days].join('・')}曜 ${time}`
  }
  return expression
}

export function formatNextRun(at: number, now: Date): string {
  const time = new Date(at)
  const clock = `${pad(time.getHours())}:${pad(time.getMinutes())}`
  const days = calendarDaysBetween(now, time)
  if (days === 0) return clock
  if (days === 1) return `明日 ${clock}`
  return `${time.getMonth() + 1}/${time.getDate()} ${clock}`
}
