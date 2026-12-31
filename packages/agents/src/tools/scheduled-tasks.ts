import { obj, oneOf, opt, str } from '@earendil-works/pi-schema'
import { defineTool } from '@earendil-works/pi-durable'
import type { ToolExecutionApi } from '@earendil-works/pi-durable'
import type { Context } from '@earendil-works/chord/context'
import type { Schedule } from '../agent/scheduling/schedule-spec.ts'
import { scheduleParameter } from './schedule-parameter.ts'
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

const INSTRUCTION =
  'What to do in each run, without when it runs or which dates it skips; those belong in schedule. Each reservation has a text of its own: for the birthdays of a father on 3/4 and a mother on 7/19, make 父の誕生日を知らせる and 母の誕生日を知らせる, never one text that lists both. It is read when it runs: name a day by its date, such as 12月31日10時からの会議を知らせる, and never as 明日 or 来週. The user reads it as the name of the reservation.'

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
        'Reserve work for this agent: one-time (run_at or delay_seconds), fixed interval, or five-field numeric cron with explicit IANA timezone. Repeat only when the owner says so, such as every day or 毎週; a weekday or time alone, such as Friday at 5 p.m. or 金曜の17時, means once, on the next one. When the time given is that of an appointment and not of the reminder, remind one hour before it and say so. For several reservations, or changes to several, make all the calls in the same turn. Only an owner run may create recurring schedules. Each reservation stops after 100 executions (365 when it runs at most once a day) or at end_at, whichever comes first. Updates and resumes do not replenish the budget. A scheduled-only run may create only a one-time follow-up (kind: "once") within the follow-up hop limit. Missed times coalesce to the latest; one unfinished execution per reservation. Scheduled runs finish silently unless send_outbox is called. The result has nextRun: tell the user the same date, weekday and time in the usual form of their language, without seconds or the UTC offset.',
      replay: 'safe',
      parameters: obj(
        {
          instruction: str({ minLength: 1, maxLength: 16000, description: INSTRUCTION }),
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
        "List this agent's reservations, next run times (nextRun) and retained execution receipts. Tell the user nextRun as the same date, weekday and time in the usual form of their language, without seconds or the UTC offset. submitted means accepted, not successful. Pass nextCursor to continue.",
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
        "Pause, resume, or revise the instruction, schedule, or session_mode of this agent's reservation. Take task_id from an earlier result in this conversation, and list the reservations first only when none has it. Resuming a cancelled one brings it back; do that instead of making a new one when the owner regrets a cancellation. An owner-only run may update any reservation. A scheduled-only run may update only one-time follow-ups and cannot make them recurring.",
      replay: 'unsafe',
      parameters: obj(
        {
          task_id: str({ minLength: 1, maxLength: 100 }),
          action: opt(oneOf(['pause', 'resume', 'edit'])),
          instruction: opt(str({ minLength: 1, maxLength: 16000, description: INSTRUCTION })),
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
        "Stop future executions of this agent's reservation. Take task_id from an earlier result in this conversation, and list the reservations first only when none has it. A claimed or admitted current execution may still finish; this never cancels the conversation. It can be undone with update_scheduled_task. An owner-only run may cancel any reservation. A scheduled-only run may cancel only one-time follow-ups.",
      replay: 'safe',
      parameters: obj({ task_id: str({ minLength: 1, maxLength: 100 }) }, { open: true }),
      execute: (args, api, context) => run({ ...args, operation: 'cancel' }, api, context),
    }),
  ]
}
