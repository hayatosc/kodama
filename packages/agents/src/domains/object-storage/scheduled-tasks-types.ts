import * as v from 'valibot'
import { parseEnum, parseJsonValue } from '../../shared/reylo.ts'
import { ScheduleRuleSchema, type ScheduleRule } from '../../protocol/schedules.ts'
import { AGENT_SCHEDULE_MAX_EXECUTIONS } from '../../protocol/schedules.ts'

export const MAX_SCHEDULE_EXECUTIONS = AGENT_SCHEDULE_MAX_EXECUTIONS

export const TASK_CATEGORIES = ['followup', 'schedule'] as const
export const SESSION_MODES = ['resume', 'new'] as const
export const TASK_STATES = ['active', 'paused', 'completed', 'cancelled', 'failed'] as const
export const OCCURRENCE_STATES = ['dispatching', 'submitted', 'settled', 'failed'] as const

export interface ScheduledTask {
  id: string
  sourceTask: string
  sourceEntry: number
  arguments: string
  instruction: string
  rule: ScheduleRule
  category: (typeof TASK_CATEGORIES)[number]
  followupHop: number
  sessionMode: (typeof SESSION_MODES)[number]
  state: (typeof TASK_STATES)[number]
  nextDue: number | null
  cursor: number | null
  createdAt: number
}

export interface ScheduledOccurrence {
  id: string
  taskId: string
  nominalAt: number
  coalescedFrom: number
  state: (typeof OCCURRENCE_STATES)[number]
  submissionId: number | null
  admissionStarted: boolean
  retryAt: number
  attempts: number
  outcome: string | null
  settledAt: number | null
}

export interface TaskFieldsRow {
  id: string
  instruction: string
  ruleJson: string
  category: string
  followupHop: number
  sessionMode: string
  state: string
  nextDue: number | null
}

export function taskFields(row: TaskFieldsRow) {
  return {
    id: row.id,
    instruction: row.instruction,
    rule: v.parse(ScheduleRuleSchema, parseJsonValue(row.ruleJson)),
    category: parseEnum(TASK_CATEGORIES, row.category, 'scheduled task category'),
    followupHop: row.followupHop,
    sessionMode: parseEnum(SESSION_MODES, row.sessionMode, 'scheduled task sessionMode'),
    state: parseEnum(TASK_STATES, row.state, 'scheduled task state'),
    nextDue: row.nextDue,
  }
}

export function parseScheduledTask(
  row: TaskFieldsRow &
    Pick<ScheduledTask, 'sourceTask' | 'sourceEntry' | 'arguments' | 'cursor' | 'createdAt'>,
): ScheduledTask {
  return {
    ...taskFields(row),
    sourceTask: row.sourceTask,
    sourceEntry: row.sourceEntry,
    arguments: row.arguments,
    cursor: row.cursor,
    createdAt: row.createdAt,
  }
}

export function parseScheduledOccurrence(row: {
  id: string
  taskId: string
  nominalAt: number
  coalescedFrom: number
  state: string
  submissionId: number | null
  admissionStarted: boolean
  retryAt: number
  attempts: number
  outcome: string | null
  settledAt: number | null
}): ScheduledOccurrence {
  return {
    ...row,
    state: parseEnum(OCCURRENCE_STATES, row.state, 'scheduled occurrence state'),
  }
}
