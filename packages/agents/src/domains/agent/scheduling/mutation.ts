import { MAX_FOLLOWUP_HOPS } from '../../../protocol/schedules.ts'
import { LiveDoc, ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable'
import type { Harness, ToolExecutionApi } from '@earendil-works/pi-durable'
import type { Context } from '@earendil-works/chord/context'
import * as v from 'valibot'
import type { LocalDb } from '../../object-storage/db.ts'
import {
  cancelReservation,
  getReservation,
  insertReservation,
  reservationReplay,
  updateReservation,
} from '../../object-storage/scheduled-tasks.ts'
import type { ScheduledTask } from '../../object-storage/scheduled-tasks.ts'
import { mutationInputs, type MutationResume } from '../approvals/approval-resume.ts'
import {
  currentRunInputs,
  delegatedRequest,
  scheduledInputHop,
} from '../../../protocol/input-provenance.ts'
import type { ScheduleCall } from '../../capabilities/scheduled-tasks.ts'
import { nextAfter, normalizeSchedule, ScheduleSchema } from './schedule-spec.ts'
import { clearDeferredPresetSchedule } from './deferred.ts'

const CreateSchema = v.object({
  schedule: ScheduleSchema,
  instruction: v.pipe(v.string(), v.minLength(1), v.maxLength(16000)),
  session_mode: v.optional(v.picklist(['new', 'resume'])),
})

function scheduleReceipt({
  arguments: _args,
  sourceTask: _task,
  sourceEntry: _entry,
  ...receipt
}: ScheduledTask) {
  return receipt
}

export function scheduledCreationReplay(db: LocalDb, task: string, args: unknown) {
  const replay = reservationReplay(db, task, JSON.stringify(v.parse(CreateSchema, args)))
  return replay && scheduleReceipt(replay)
}

const UpdateSchema = v.pipe(
  v.object({
    task_id: v.pipe(v.string(), v.minLength(1), v.maxLength(100)),
    action: v.optional(v.picklist(['pause', 'resume', 'edit'])),
    instruction: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(16000))),
    schedule: v.optional(ScheduleSchema),
    session_mode: v.optional(v.picklist(['new', 'resume'])),
  }),
  v.check(
    (u) =>
      u.action !== undefined ||
      u.instruction !== undefined ||
      u.schedule !== undefined ||
      u.session_mode !== undefined,
    'schedule_update: provide action, instruction, schedule, or session_mode',
  ),
)
export async function mutateSchedule(
  local: LocalDb,
  harness: Harness,
  call: Exclude<ScheduleCall, { operation: 'list' }>,
  api: Pick<ToolExecutionApi, 'taskId' | 'conversationId'>,
  invocation: Context,
  checkAllowed: () => void,
  consumeApproval?: () => void,
  resume?: MutationResume,
): Promise<unknown> {
  invocation.abortSignal?.throwIfAborted()
  if (api.conversationId !== ROOT_CONVERSATION_ID) throw new Error('schedule_owner_required')
  const live = await harness.snapshot(LiveDoc, ROOT_CONVERSATION_ID, invocation)
  const inputs = await mutationInputs(
    harness,
    invocation,
    await currentRunInputs(harness, invocation),
    resume,
  )
  if (!live?.run || !inputs?.length)
    throw new Error('schedule_owner_required: current execution must contain input provenance')
  const requested =
    inputs.every((entry) => entry.kind === 'kodama.operator-message' || entry.kind === 'pi.user') ||
    inputs.every(delegatedRequest)
  let currentHop = 0
  if (!requested) {
    for (const entry of inputs) {
      const hop = scheduledInputHop(entry)
      if (hop === undefined)
        throw new Error(
          'schedule_owner_required: expected a direct, delegated or scheduled request without mixed sources',
        )
      currentHop = Math.max(currentHop, hop)
    }
  }
  const runId = live.run.taskId
  const inputIds = JSON.stringify(live.run.inputs)
  return harness.commit(async (tx) => {
    const current = await tx.doc(LiveDoc, ROOT_CONVERSATION_ID)
    if (
      current.run?.taskId !== runId ||
      JSON.stringify(current.run.inputs) !== inputIds ||
      ![...(current.tools ?? []), ...(current.nestedTools ?? [])].some(
        (tool) => tool.taskId === api.taskId && tool.status === 'running',
      )
    )
      throw new Error('schedule_execution_changed')
    invocation.abortSignal?.throwIfAborted()
    checkAllowed()
    if (call.operation === 'cancel') {
      if (!requested) {
        const target = getReservation(local, call.task_id)
        if (target && target.category !== 'followup') {
          throw new Error('schedule_owner_required: only follow-up timers can be cancelled here')
        }
      }
      const cancelled = cancelReservation(local, call.task_id, consumeApproval, String(api.taskId))
      clearDeferredPresetSchedule(local, call.task_id)
      return cancelled
    }
    if (call.operation === 'update') {
      const input = v.parse(UpdateSchema, call)
      const target = getReservation(local, input.task_id)
      if (!target) return { status: 'not_found' }
      if (!requested && target.category !== 'followup') {
        throw new Error('schedule_owner_required: scheduled runs can only update follow-ups')
      }
      if (!requested && input.schedule && input.schedule.kind !== 'once') {
        throw new Error('schedule_owner_required: autonomous updates only allow kind once')
      }
      let nextHop: number | undefined = undefined
      if (!requested && input.schedule !== undefined) {
        nextHop = currentHop + 1
        if (nextHop > MAX_FOLLOWUP_HOPS) {
          throw new Error(
            `schedule_followup_limit: maximum ${MAX_FOLLOWUP_HOPS} autonomous follow-up hops reached`,
          )
        }
      }
      const now = Date.now()
      const rule = input.schedule ? normalizeSchedule(input.schedule, now) : undefined
      let nextDue: number | null | undefined = undefined
      if (rule) {
        const first = nextAfter(rule, rule.start - 1)
        if (first === undefined) throw new TypeError('schedule_empty')
        nextDue = first
      } else if (input.action === 'resume') {
        const anchor = Math.max(now, target.cursor ?? target.rule.start - 1)
        const resumed = nextAfter(target.rule, anchor)
        if (resumed === undefined) throw new TypeError('schedule_empty')
        nextDue = resumed
      }
      const result = updateReservation(
        local,
        input.task_id,
        {
          ...(input.action === undefined ? {} : { action: input.action }),
          ...(input.instruction === undefined ? {} : { instruction: input.instruction }),
          ...(rule === undefined ? {} : { rule }),
          ...(nextDue === undefined ? {} : { nextDue }),
          ...(input.session_mode === undefined ? {} : { sessionMode: input.session_mode }),
          ...(nextHop === undefined ? {} : { followupHop: nextHop }),
        },
        consumeApproval,
      )
      if (input.action === 'pause' || input.action === 'resume') {
        clearDeferredPresetSchedule(local, input.task_id)
      }
      return result.status === 'updated'
        ? { ...result, task: scheduleReceipt(result.task) }
        : result
    }
    const input = v.parse(CreateSchema, call)
    if (!requested && input.schedule.kind !== 'once') {
      throw new Error('schedule_owner_required: scheduled runs can only create follow-ups')
    }
    const args = JSON.stringify(input)
    const replay = reservationReplay(local, String(api.taskId), args)
    if (replay) return scheduleReceipt(replay)
    const nextHop = requested ? 0 : currentHop + 1
    if (!requested && nextHop > MAX_FOLLOWUP_HOPS) {
      throw new Error(
        `schedule_followup_limit: maximum ${MAX_FOLLOWUP_HOPS} autonomous follow-up hops reached`,
      )
    }
    const now = Date.now()
    const rule = normalizeSchedule(input.schedule, now)
    const first = nextAfter(rule, rule.start - 1)
    if (first === undefined) throw new TypeError('schedule_empty')
    const task = insertReservation(
      local,
      {
        sourceTask: String(api.taskId),
        sourceEntry: Math.max(...inputs.map((entry) => entry.id)),
        arguments: args,
        instruction: input.instruction,
        rule,
        nextDue: first,
        category: requested ? 'schedule' : 'followup',
        followupHop: nextHop,
        sessionMode: input.session_mode ?? (requested ? 'new' : 'resume'),
      },
      now,
      consumeApproval,
    )
    return scheduleReceipt(task)
  }, invocation)
}
