import { int, lit, obj, oneOf, opt, str, union } from '@earendil-works/pi-schema'
import { defineTool } from '@earendil-works/pi-durable'
import type { ToolExecutionApi } from '@earendil-works/pi-durable'
import type { Context } from '@earendil-works/chord/context'
import type { Schedule } from '../agent/scheduling/schedule-spec.ts'
import { LARGE_TOOL_OUTPUT_BYTES } from '../lib/tool-output.ts'

import type { SessionMode } from '../protocol.ts'

export type ScheduleCall =
  | { operation: 'create'; schedule: Schedule; instruction: string; session_mode?: SessionMode }
  | {
      operation: 'list'
      filter?: 'active' | 'paused' | 'completed' | 'cancelled' | 'failed'
      cursor?: string
    }
  | { operation: 'cancel'; task_id: string }
  | {
      operation: 'update'
      task_id: string
      action?: 'pause' | 'resume' | 'edit'
      instruction?: string
      schedule?: Schedule
      session_mode?: SessionMode
    }

export type ScheduleTools = (
  call: ScheduleCall,
  api: ToolExecutionApi,
  context: Context,
) => Promise<string>

const bounds = { start_at: opt(str()), end_at: opt(str()) }
const scheduleParameter = union([
  obj(
    {
      kind: lit('once'),
      run_at: opt(
        str({
          description:
            'For a clock time such as 9 a.m.: RFC 3339 with the offset of the user, e.g. 2027-01-05T09:00:00+09:00.',
        }),
      ),
      delay_seconds: opt(
        int({
          minimum: 60,
          maximum: 31536000,
          description: 'Only when the user asks for a delay such as in 30 minutes.',
        }),
      ),
    },
    { open: true },
  ),
  obj(
    {
      kind: lit('interval'),
      every_seconds: int({ minimum: 60, maximum: 31536000 }),
      ...bounds,
    },
    { open: true },
  ),
  obj(
    {
      kind: lit('cron'),
      expression: str({ maxLength: 256 }),
      timezone: str({ maxLength: 100 }),
      ...bounds,
    },
    { open: true },
  ),
])

export function createScheduleTools(execute?: ScheduleTools) {
  const run = async (call: ScheduleCall, api: ToolExecutionApi, context: Context) => {
    if (!execute) throw new Error('Scheduling is unavailable in this runtime')
    return { output: [{ type: 'text' as const, text: await execute(call, api, context) }] }
  }
  return [
    defineTool({
      name: 'schedule_task',
      outputLimits: { maxBytes: LARGE_TOOL_OUTPUT_BYTES },
      description:
        'Reserve work for this agent: one-time (run_at or delay_seconds), fixed interval, or five-field numeric cron with explicit IANA timezone. Only an owner run may create recurring schedules. Each reservation stops after 100 executions (365 when it runs at most once a day) or at end_at, whichever comes first. Updates and resumes do not replenish the budget. A scheduled-only run may create only a one-time follow-up (kind: "once") within the follow-up hop limit. Missed times coalesce to the latest; one unfinished execution per reservation. Scheduled runs finish silently unless send_outbox is called. The result has nextRun: tell the user that date and time as written.',
      replay: 'safe',
      parameters: obj(
        {
          instruction: str({ minLength: 1, maxLength: 16000 }),
          schedule: scheduleParameter,
          session_mode: opt(oneOf(['new', 'resume'])),
        },
        { open: true },
      ),
      execute: (args, api, context) => run({ ...args, operation: 'create' }, api, context),
    }),
    defineTool({
      name: 'list_scheduled_tasks',
      outputLimits: { maxBytes: LARGE_TOOL_OUTPUT_BYTES },
      description:
        "List this agent's reservations, next run times (nextRun) and retained execution receipts. Tell the user the date and time of nextRun as written. submitted means accepted, not successful. Pass nextCursor to continue.",
      replay: 'safe',
      parameters: obj(
        {
          filter: opt(oneOf(['active', 'paused', 'completed', 'cancelled', 'failed'])),
          cursor: opt(str({ maxLength: 100 })),
        },
        { open: true },
      ),
      execute: (args, api, context) => run({ ...args, operation: 'list' }, api, context),
    }),
    defineTool({
      name: 'update_scheduled_task',
      outputLimits: { maxBytes: LARGE_TOOL_OUTPUT_BYTES },
      description:
        "Pause, resume, or revise the instruction, schedule, or session_mode of this agent's reservation. An owner-only run may update any reservation. A scheduled-only run may update only one-time follow-ups and cannot make them recurring.",
      replay: 'unsafe',
      parameters: obj(
        {
          task_id: str({ minLength: 1, maxLength: 100 }),
          action: opt(oneOf(['pause', 'resume', 'edit'])),
          instruction: opt(str({ minLength: 1, maxLength: 16000 })),
          schedule: opt(scheduleParameter),
          session_mode: opt(oneOf(['new', 'resume'])),
        },
        { open: true },
      ),
      execute: (args, api, context) => run({ ...args, operation: 'update' }, api, context),
    }),
    defineTool({
      name: 'cancel_scheduled_task',
      description:
        "Stop future executions of this agent's reservation. A claimed or admitted current execution may still finish; this never cancels the conversation. An owner-only run may cancel any reservation. A scheduled-only run may cancel only one-time follow-ups.",
      replay: 'safe',
      parameters: obj({ task_id: str({ minLength: 1, maxLength: 100 }) }, { open: true }),
      execute: (args, api, context) => run({ ...args, operation: 'cancel' }, api, context),
    }),
  ]
}
