/**
 * What the profile panel shows about an agent, in the shapes `AgentService` returns: its
 * reservations (`scheduledTasks`), its own memories (`memories`), and its tools with their
 * policies (`AgentSettings.tools` and `toolPolicy`).
 *
 * @module
 */

import { calendarDaysBetween } from '#shared/lib/dates.js'
import type { AgentLook, RunState } from '#entities/agent/index.js'
import type {
  AgentSettings,
  MemoryKind,
  MemoryView,
  ScheduleRule,
  ScheduledTaskView,
} from '@kodama/agents/protocol'

/** The agent the panel is about. */
export type ProfileAgent = {
  displayName: string
  slug?: string
  status: RunState
  avatar: AgentLook
}

/** The badge word for each memory kind (docs/memory.md — Kinds). */
export const MEMORY_KIND_WORDS: Record<MemoryKind, string> = {
  fact: '事実',
  instruction: '指示',
  event: '出来事',
  task: 'タスク',
}

/** How a memory was written, as the list says it. */
export const MEMORY_ORIGIN_WORDS: Record<MemoryView['origin'], string> = {
  remember: '依頼から',
  extraction: '会話から',
  consolidation: '整理から',
  shared: '共有から',
}

/** What the agent does when it calls a tool (docs/agents.md — Tool approvals). */
export type ToolPolicy = NonNullable<AgentSettings['toolPolicy']>[string]

/** The words for each policy, in the order the select lists them. */
export const TOOL_POLICY_WORDS: Record<ToolPolicy, string> = {
  allow: '許可',
  auto: '自動',
  ask: '確認',
  deny: '拒否',
}

/** One tool the agent may use. */
export type AgentTool = {
  name: string
  description: string
  /** Listed in `AgentSettings.tools`. */
  enabled: boolean
  /** `toolPolicy[name]`; a tool missing there is allowed. */
  policy: ToolPolicy
  /** Assigned MCP tools are displayed, not managed, in this pane. */
  external?: boolean
  /** Membership cannot be changed here. */
  locked?: boolean
}

const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土']

const pad = (value: number) => String(value).padStart(2, '0')

/**
 * How a reservation repeats, in a few words: 「毎日 09:00」, 「平日 08:30」, 「毎週日曜 09:00」,
 * 「30分ごと」, 「90秒ごと」, or 「11/7 09:00 に1回」. A cron rule keeps its own wall-clock time and
 * names its time zone when it differs from the device's; rules outside these shapes keep their
 * expression.
 *
 * @param deviceZone - The device's IANA time zone, which the panel's other times are in.
 */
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

/** A five-field cron expression in words, or the expression itself outside the usual shapes. */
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

/** The reservations the panel lists: the ones that still run or wait to resume. */
export function currentTasks(tasks: readonly ScheduledTaskView[]): ScheduledTaskView[] {
  return tasks.filter((task) => task.state === 'active' || task.state === 'paused')
}

/** A reservation's label: the first line of its instruction, cut to 40 characters. */
export function taskLabel(task: ScheduledTaskView): string {
  const line = task.instruction.trim().split('\n')[0] ?? ''
  const chars = Array.from(line)
  return chars.length > 40 ? `${chars.slice(0, 39).join('')}…` : line
}

/** The earliest next time among the active reservations, if any is due. */
export function nextRun(tasks: readonly ScheduledTaskView[]): number | undefined {
  const times = tasks.flatMap((task) =>
    task.state === 'active' && task.nextDue !== undefined ? [task.nextDue] : [],
  )
  return times.length === 0 ? undefined : Math.min(...times)
}

/** A next time as the panel writes it: `03:00` today, 「明日 03:00」, then `11/27 03:00`. */
export function formatNextRun(at: number, now: Date): string {
  const time = new Date(at)
  const clock = `${pad(time.getHours())}:${pad(time.getMinutes())}`
  const days = calendarDaysBetween(now, time)
  if (days === 0) return clock
  if (days === 1) return `明日 ${clock}`
  return `${time.getMonth() + 1}/${time.getDate()} ${clock}`
}

/** A memory's date as the list writes it, such as `10/30`, in the device's time zone. */
export function formatMemoryDate(at: number): string {
  const date = new Date(at)
  return `${date.getMonth() + 1}/${date.getDate()}`
}

/**
 * The memories whose content or kind word contains the query, ignoring case and surrounding
 * spaces; all of them for an empty query.
 */
export function filterMemories(memories: readonly MemoryView[], query: string): MemoryView[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return [...memories]
  return memories.filter(
    (memory) =>
      memory.content.toLowerCase().includes(needle) ||
      MEMORY_KIND_WORDS[memory.kind].includes(needle),
  )
}
