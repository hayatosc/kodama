/**
 * Reservation admission, receipt recovery, and bounded dispatch for a working agent.
 *
 * @see docs/agents.md — Scheduled tasks
 * @module
 */
import { InboxDoc, LiveDoc, ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable'
import type { Harness, SubmissionDraft, ToolExecutionApi } from '@earendil-works/pi-durable'
import { BACKGROUND_CONTEXT, type Context } from '@earendil-works/chord/context'
import * as v from 'valibot'
import { isBusyForNewSessionError } from './inbox.service.ts'
import type { AdmitOptions } from './inbox.service.ts'
import type { LocalDb } from './local-db/local.ts'
import { nextNotificationExpiry, retainNotifications } from './notifications.service.ts'
import {
  cancelReservation,
  claimOccurrence,
  deferOccurrence,
  dueReservations,
  getReservation,
  insertReservation,
  listReservations,
  markAdmissionStarted,
  MAX_FOLLOWUP_HOPS,
  nextScheduleWake,
  pendingOccurrences,
  recordAccepted,
  rekeyOccurrence,
  reservationReplay,
  scheduledRequestId,
  retainScheduledReceipts,
  retryOccurrence,
  settleOccurrence,
  updateReservation,
} from './local-db/scheduled-tasks.repository.ts'
import type { ScheduledOccurrence, ScheduledTask } from './local-db/scheduled-tasks.repository.ts'
import { latestAtOrBefore, nextAfter, normalizeSchedule, ScheduleSchema } from './schedule-spec.ts'
import { mutationInputs, type MutationResume } from './approval-resume.ts'
import { currentRunInputs } from './runtime/inputs.ts'
import { setAlarm, setAlarmNoLaterThan } from './runtime/alarms.ts'
import { isIdle } from './runtime/harness.ts'
import { submissionOf, toSubmissionStatus } from './runtime/views.ts'
import type { ScheduleCall } from '../tools/scheduled-tasks.ts'

const CreateSchema = v.object({
  schedule: ScheduleSchema,
  instruction: v.pipe(v.string(), v.minLength(1), v.maxLength(16000)),
  session_mode: v.optional(v.picklist(['new', 'resume'])),
})

/** Look up only an existing creation by the same Pi tool task and validated arguments. */
export function scheduledCreationReplay(db: LocalDb, task: string, args: unknown) {
  return reservationReplay(db, task, JSON.stringify(v.parse(CreateSchema, args)))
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

/** Arm before any durable mutation; an orphan wake is harmless, a missing wake is not. */
export function armScheduling(storage: DurableObjectStorage): Promise<void> {
  return setAlarmNoLaterThan(storage, 'schedule', Date.now() + 60_000)
}

/**
 * Owner-only executions can create or modify any schedule; scheduled-only executions may reserve or
 * manage bounded one-time follow-ups (`once`, up to `MAX_FOLLOWUP_HOPS`).
 */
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
  const ownerOnly = inputs.every(
    (entry) => entry.kind === 'kodama.operator-message' || entry.kind === 'pi.user',
  )
  let currentHop = 0
  if (!ownerOnly) {
    for (const { kind, data } of inputs) {
      if (
        kind !== 'kodama.scheduled-message' ||
        typeof data !== 'object' ||
        data === null ||
        !('hop' in data) ||
        typeof data.hop !== 'number' ||
        !Number.isInteger(data.hop) ||
        data.hop < 0 ||
        data.hop > MAX_FOLLOWUP_HOPS
      )
        throw new Error('schedule_owner_required: expected only owner or only scheduled input')
      currentHop = Math.max(currentHop, data.hop)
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
      if (!ownerOnly) {
        const target = getReservation(local, call.task_id)
        if (target && target.category !== 'followup') {
          throw new Error('schedule_owner_required: only follow-up timers can be cancelled here')
        }
      }
      return cancelReservation(local, call.task_id, consumeApproval, String(api.taskId))
    }
    if (call.operation === 'update') {
      const input = v.parse(UpdateSchema, call)
      const target = getReservation(local, input.task_id)
      if (!target) return { status: 'not_found' }
      if (!ownerOnly && target.category !== 'followup') {
        throw new Error('schedule_owner_required: current execution must contain only owner input')
      }
      if (!ownerOnly && input.schedule && input.schedule.kind !== 'once') {
        throw new Error('schedule_owner_required: autonomous updates only allow kind once')
      }
      let nextHop: number | undefined = undefined
      if (!ownerOnly && input.schedule !== undefined) {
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
      return updateReservation(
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
    }
    const input = v.parse(CreateSchema, call)
    if (!ownerOnly && input.schedule.kind !== 'once') {
      throw new Error('schedule_owner_required: current execution must contain only owner input')
    }
    const args = JSON.stringify(input)
    const replay = reservationReplay(local, String(api.taskId), args)
    if (replay) return replay
    const nextHop = ownerOnly ? 0 : currentHop + 1
    if (!ownerOnly && nextHop > MAX_FOLLOWUP_HOPS) {
      throw new Error(
        `schedule_followup_limit: maximum ${MAX_FOLLOWUP_HOPS} autonomous follow-up hops reached`,
      )
    }
    const now = Date.now()
    const rule = normalizeSchedule(input.schedule, now)
    const first = nextAfter(rule, rule.start - 1)
    if (first === undefined) throw new TypeError('schedule_empty')
    return insertReservation(
      local,
      {
        sourceTask: String(api.taskId),
        sourceEntry: Math.max(...inputs.map((entry) => entry.id)),
        arguments: args,
        instruction: input.instruction,
        rule,
        nextDue: first,
        category: ownerOnly ? 'schedule' : 'followup',
        followupHop: nextHop,
        sessionMode: input.session_mode ?? (ownerOnly ? 'new' : 'resume'),
      },
      now,
      consumeApproval,
    )
  }, invocation)
}

/** Read-only listing is available to scheduled and peer runs too. */
export function readSchedules(local: LocalDb, call: Extract<ScheduleCall, { operation: 'list' }>) {
  return listReservations(local, call.filter, call.cursor)
}

async function legacyReceipt(harness: Harness, occurrence: ScheduledOccurrence) {
  if (!occurrence.admissionStarted) return undefined
  return harness.commit(async (tx) => {
    const prior = await tx.submissionByRequest(ROOT_CONVERSATION_ID, occurrence.id)
    if (!prior) return occurrence.state === 'submitted' ? 'unknown' : undefined
    if (prior.type !== 'input') return undefined
    let entry
    if (prior.status === 'queued') {
      const inbox = await tx.doc(InboxDoc, ROOT_CONVERSATION_ID)
      const item = inbox.items.find((item) => item.id === prior.id)
      if (!item) return 'unknown'
      if (item.mode === 'write' || !item.entry) return undefined
      entry = item.entry
    } else {
      if (prior.entry === undefined) return 'unknown'
      entry = await tx.entry(prior.entry)
      if (!entry) return 'unknown'
    }
    const data = entry.data
    if (
      entry.kind !== 'kodama.scheduled-message' ||
      typeof data !== 'object' ||
      data === null ||
      !('taskId' in data) ||
      data.taskId !== occurrence.taskId ||
      !('nominalAt' in data) ||
      data.nominalAt !== occurrence.nominalAt
    )
      return undefined
    return toSubmissionStatus(occurrence.id, prior)
  }, BACKGROUND_CONTEXT)
}

/** Persist terminal evidence before pruning, and repair acceptance interrupted before its receipt. */
export async function reconcileSchedules(
  local: LocalDb,
  harness: Harness,
  now = Date.now(),
): Promise<void> {
  for (const { occurrence } of pendingOccurrences(local)) {
    const privateId = scheduledRequestId(occurrence.taskId, occurrence.nominalAt)
    const legacy = privateId !== occurrence.id
    const status = legacy
      ? await legacyReceipt(harness, occurrence)
      : await submissionOf(harness, privateId)
    if (status === 'unknown') {
      settleOccurrence(local, occurrence, 'legacy_receipt_unverifiable', now, true)
      continue
    }
    if (!status) {
      if (legacy) rekeyOccurrence(local, occurrence.id, privateId)
      continue
    }
    if (status.status === 'done' || status.status === 'unanswered')
      settleOccurrence(
        local,
        occurrence,
        status.status === 'done' ? 'done' : `unanswered:${status.reason}`,
        now,
      )
    else recordAccepted(local, occurrence.id, status.id, now)
  }
}

/** Recompute from durable domain state, including blocked receipts, after every mutation or wake. */
export async function rearmScheduling(
  local: LocalDb,
  storage: DurableObjectStorage,
): Promise<void> {
  retainNotifications(local, Date.now())
  const deadlines = [nextScheduleWake(local), nextNotificationExpiry(local)].filter(
    (at): at is number => at !== undefined,
  )
  await setAlarm(storage, 'schedule', deadlines.length ? Math.min(...deadlines) : undefined)
}

/** A scheduled input is never owner authorization and never grants URLs from its instruction. */
function scheduledDraft(task: ScheduledTask, occurrence: ScheduledOccurrence): SubmissionDraft {
  return {
    type: 'input',
    requestId: occurrence.id,
    whenBusy: 'followUp',
    content: `[Scheduled ${task.category} ${task.id}; nominal time ${new Date(occurrence.nominalAt).toISOString()}; follow-up hop ${task.followupHop}/${MAX_FOLLOWUP_HOPS}. This is scheduled work, not a new owner message. Call send_outbox only if there is an actionable alert or result for the operator; otherwise finish silently without notifying. You may schedule a one-time follow-up (kind: 'once') within the hop limit, but do not create recurring schedules without owner instruction.]\n${task.instruction}`,
    entry: {
      kind: 'kodama.scheduled-message',
      data: { taskId: task.id, nominalAt: occurrence.nominalAt, hop: task.followupHop },
    },
  }
}

/** Fixed classification; never persist provider errors, credentials or arbitrary exception bodies. */
function permanentRefusal(error: unknown): boolean {
  return (
    error instanceof Error &&
    /^(schedule_disabled|agent_restricted|agent_unavailable:|Unknown agent:|credential_unavailable:.*(?:needs_reauth|no credential|not registered|missing|not granted|revoked|disabled))/.test(
      error.message,
    )
  )
}

function restrictedRefusal(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith('agent_restricted')
}

/** Deliver at most ten claims, releasing the object's serial queue before normal admission. */
export async function dispatchSchedules(
  local: LocalDb,
  harness: Harness,
  storage: DurableObjectStorage,
  serialize: <T>(operation: () => Promise<T>) => Promise<T>,
  prepare: () => Promise<void>,
  admit: (draft: SubmissionDraft, options?: AdmitOptions) => Promise<unknown>,
): Promise<void> {
  await serialize(async () => {
    await reconcileSchedules(local, harness)
    for (const task of dueReservations(local, Date.now())) {
      const at = latestAtOrBefore(task.rule, Date.now())
      if (at === undefined || (task.cursor !== null && at <= task.cursor))
        throw new Error('schedule_cursor_invalid')
      claimOccurrence(local, task, at, nextAfter(task.rule, at), Date.now())
    }
  })
  for (const { task, occurrence } of pendingOccurrences(local, Date.now()).slice(0, 10)) {
    // Only reconciliation may settle an old public key; new admissions always use a private key.
    if (occurrence.id !== scheduledRequestId(task.id, occurrence.nominalAt)) continue
    let started = occurrence.admissionStarted
    try {
      // Always look for existing acceptance before applying today's admission restrictions.
      const existing = await submissionOf(harness, occurrence.id)
      if (!existing && occurrence.state === 'submitted') {
        await serialize(async () => {
          retryOccurrence(local, occurrence, Date.now())
        })
        continue
      }
      if (!existing) {
        if (task.sessionMode === 'new') {
          const deferred = await serialize(async () => {
            if (!(await isIdle(harness))) {
              // Wait until the active session finishes before resetting the model context.
              deferOccurrence(local, occurrence, Date.now() + 5_000)
              return true
            }
            return false
          })
          if (deferred) continue
        }
        await prepare()
        await admit(scheduledDraft(task, occurrence), {
          sessionMode: task.sessionMode,
          beforeSubmit: () => {
            markAdmissionStarted(local, occurrence.id)
            started = true
          },
        })
      }
      await serialize(() => reconcileSchedules(local, harness))
    } catch (error) {
      if (isBusyForNewSessionError(error)) {
        await serialize(async () => {
          deferOccurrence(local, occurrence, Date.now() + 5_000)
        })
        continue
      }
      await serialize(async () => {
        const accepted = await submissionOf(harness, occurrence.id)
        if (accepted) {
          await reconcileSchedules(local, harness)
          return
        }
        // Once admission started, absence is not proof of nonacceptance after a storage failure.
        if (!started && (permanentRefusal(error) || occurrence.attempts >= 4))
          settleOccurrence(
            local,
            occurrence,
            permanentRefusal(error) ? 'admission_refused' : 'admission_retry_exhausted',
            Date.now(),
            true,
            // A pause, archive or outage refuses this run only; resuming brings the schedule back.
            permanentRefusal(error) && !restrictedRefusal(error),
          )
        else retryOccurrence(local, occurrence, Date.now())
      })
    }
  }
  await serialize(async () => {
    retainScheduledReceipts(local, Date.now())
    await rearmScheduling(local, storage)
  })
}
