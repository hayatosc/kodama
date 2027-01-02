import * as v from 'valibot'
import type { SessionMode } from './inbox.ts'

const scheduleDateValue = v.string()
const scheduleBounds = {
  start_at: v.optional(scheduleDateValue),
  end_at: v.optional(scheduleDateValue),
}

export const ScheduleSchema = v.variant('kind', [
  v.object({
    kind: v.literal('once'),
    run_at: v.optional(scheduleDateValue),
    delay_seconds: v.optional(
      v.pipe(v.number(), v.integer(), v.minValue(60), v.maxValue(31_536_000)),
    ),
  }),
  v.object({
    kind: v.literal('interval'),
    every_seconds: v.pipe(v.number(), v.integer(), v.minValue(60), v.maxValue(31_536_000)),
    ...scheduleBounds,
  }),
  v.object({
    kind: v.literal('cron'),
    expression: v.pipe(v.string(), v.maxLength(256)),
    timezone: v.pipe(v.string(), v.maxLength(100)),
    ...scheduleBounds,
  }),
])
export type Schedule = v.InferOutput<typeof ScheduleSchema>

export const ScheduleRuleSchema = v.variant('kind', [
  v.object({ kind: v.literal('once'), start: v.number() }),
  v.object({
    kind: v.literal('interval'),
    start: v.number(),
    every: v.number(),
    end: v.optional(v.number()),
  }),
  v.object({
    kind: v.literal('cron'),
    start: v.number(),
    expression: v.string(),
    timezone: v.string(),
    end: v.optional(v.number()),
  }),
])

export type ScheduleRule =
  | { kind: 'once'; start: number }
  | { kind: 'interval'; start: number; every: number; end?: number }
  | { kind: 'cron'; start: number; expression: string; timezone: string; end?: number }

export const AGENT_SCHEDULE_MAX_EXECUTIONS = 100
export const MAX_FOLLOWUP_HOPS = 5
export const MAX_ACTIVE_FOLLOWUPS = 10

export type ScheduledTaskState = 'active' | 'paused' | 'completed' | 'cancelled' | 'failed'

export interface ScheduledRunView {
  nominalAt: number
  state: 'dispatching' | 'submitted' | 'settled' | 'failed'
  outcome?: string
  settledAt?: number
}

export interface ScheduledTaskView {
  taskId: string
  rule: ScheduleRule
  instruction: string
  category: 'schedule' | 'followup'
  sessionMode: SessionMode
  state: ScheduledTaskState
  nextDue?: number
  executions?: number
  maxExecutions?: number
  latest?: ScheduledRunView
}

export interface ScheduledTaskQuery {
  state?: ScheduledTaskState | 'open'
  cursor?: string
}

export interface ScheduledTaskPage {
  tasks: ScheduledTaskView[]
  nextCursor?: string
}
