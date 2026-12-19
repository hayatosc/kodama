import { calendarDaysBetween } from '#shared/lib/dates.js'
import type { AgentLook, RunState } from '#entities/agent/index.js'
import type {
  AgentSettings,
  MemoryKind,
  MemoryView,
  ScheduleRule,
  ScheduledTaskView,
} from '@kodama/agents/protocol'

export type ProfileAgent = {
  displayName: string
  slug?: string
  status: RunState
  avatar: AgentLook
}

export const MEMORY_KIND_WORDS: Record<MemoryKind, string> = {
  fact: '事実',
  instruction: '指示',
  event: '出来事',
  task: 'タスク',
}

export const MEMORY_ORIGIN_WORDS: Record<MemoryView['origin'], string> = {
  remember: '依頼から',
  extraction: '会話から',
  consolidation: '整理から',
  shared: '共有から',
}

export type ToolPolicy = NonNullable<AgentSettings['toolPolicy']>[string]

export type AgentTool = {
  name: string
  description: string
  enabled: boolean
  policy: ToolPolicy
  standardPolicy?: Exclude<ToolPolicy, 'deny'>
  external?: boolean
  writeConfirmation?: 'auto' | 'ask' | 'mixed'
  locked?: boolean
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
  const [minute, hour, dayOfMonth, month, dayOfWeek] = expression.split(' ')
  if (!/^\d+$/.test(minute ?? '') || !/^\d+$/.test(hour ?? '')) return expression
  if (dayOfMonth !== '*' || month !== '*') return expression
  const time = `${pad(Number(hour))}:${pad(Number(minute))}`
  if (dayOfWeek === '*') return `毎日 ${time}`
  if (dayOfWeek === '1-5') return `平日 ${time}`
  const day = WEEKDAYS[Number(dayOfWeek)]
  if (/^[0-6]$/.test(dayOfWeek ?? '') && day) return `毎週${day}曜 ${time}`
  return expression
}

export function currentTasks(tasks: readonly ScheduledTaskView[]): ScheduledTaskView[] {
  return tasks.filter((task) => task.state === 'active' || task.state === 'paused')
}

export function taskLabel(task: ScheduledTaskView): string {
  const line = task.instruction.trim().split('\n')[0] ?? ''
  const chars = Array.from(line)
  return chars.length > 40 ? `${chars.slice(0, 39).join('')}…` : line
}

export function nextRun(tasks: readonly ScheduledTaskView[]): number | undefined {
  const times = tasks.flatMap((task) =>
    task.state === 'active' && task.nextDue !== undefined ? [task.nextDue] : [],
  )
  return times.length === 0 ? undefined : Math.min(...times)
}

export function formatNextRun(at: number, now: Date): string {
  const time = new Date(at)
  const clock = `${pad(time.getHours())}:${pad(time.getMinutes())}`
  const days = calendarDaysBetween(now, time)
  if (days === 0) return clock
  if (days === 1) return `明日 ${clock}`
  return `${time.getMonth() + 1}/${time.getDate()} ${clock}`
}

export function formatMemoryDate(at: number): string {
  const date = new Date(at)
  return `${date.getMonth() + 1}/${date.getDate()}`
}

export function filterMemories(memories: readonly MemoryView[], query: string): MemoryView[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return [...memories]
  return memories.filter(
    (memory) =>
      memory.content.toLowerCase().includes(needle) ||
      MEMORY_KIND_WORDS[memory.kind].includes(needle),
  )
}
