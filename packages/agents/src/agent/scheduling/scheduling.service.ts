import { InboxDoc, LiveDoc, ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable'
import type { Harness, SubmissionDraft, ToolExecutionApi } from '@earendil-works/pi-durable'
import { BACKGROUND_CONTEXT, type Context } from '@earendil-works/chord/context'
import * as v from 'valibot'
import { isBusyForNewSessionError } from '../inbox.service.ts'
import type { AdmitOptions } from '../inbox.service.ts'
import type { LocalDb } from '../local-db/local.ts'
import { nextNotificationExpiry, retainNotifications } from '../notifications.service.ts'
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
  upsertSeededReservation,
} from '../local-db/scheduled-tasks.repository.ts'
import type { ScheduledOccurrence, ScheduledTask } from '../local-db/scheduled-tasks.repository.ts'
import { latestAtOrBefore, nextAfter, normalizeSchedule, ScheduleSchema } from './schedule-spec.ts'
import { mutationInputs, type MutationResume } from '../approval-resume.ts'
import { resumeInput } from '../runtime/background-context.ts'
import { currentRunInputs, isSameExecution } from '../runtime/inputs.ts'
import { setAlarm, setAlarmNoLaterThan } from '../runtime/alarms.ts'
import { isIdle } from '../runtime/harness.ts'
import { submissionOf, toSubmissionStatus } from '../runtime/views.ts'
import type { ScheduleCall } from '../../tools/scheduled-tasks.ts'
import { sha256Hex } from '../../lib/hash.ts'
import { localTime } from '../../lib/timezone.ts'
import { toolPage } from '../../lib/tool-output.ts'

const CreateSchema = v.object({
  schedule: ScheduleSchema,
  instruction: v.pipe(v.string(), v.minLength(1), v.maxLength(16000)),
  session_mode: v.exactOptional(v.picklist(['new', 'resume'])),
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
    action: v.exactOptional(v.picklist(['pause', 'resume', 'edit'])),
    instruction: v.exactOptional(v.pipe(v.string(), v.minLength(1), v.maxLength(16000))),
    schedule: v.exactOptional(ScheduleSchema),
    session_mode: v.exactOptional(v.picklist(['new', 'resume'])),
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

const ScheduleCallSchema = v.variant('operation', [
  v.object({ operation: v.literal('create'), ...CreateSchema.entries }),
  v.object({
    operation: v.literal('list'),
    filter: v.exactOptional(v.picklist(['active', 'paused', 'completed', 'cancelled', 'failed'])),
    cursor: v.exactOptional(v.pipe(v.string(), v.maxLength(100))),
  }),
  v.object({ operation: v.literal('update'), ...UpdateSchema.entries }),
  v.object({ operation: v.literal('cancel'), task_id: UpdateSchema.entries.task_id }),
])

export function armScheduling(storage: DurableObjectStorage): Promise<void> {
  return setAlarmNoLaterThan(storage, 'schedule', Date.now() + 60_000)
}

type ScheduleChange = Exclude<ScheduleCall, { operation: 'list' }>

function changeSchedule(
  local: LocalDb,
  call: ScheduleChange,
  source: { ownerOnly: boolean; hop: number; task: string; entry: number },
  timezone: string | undefined,
  consumeApproval?: () => void,
): unknown {
  const { ownerOnly, hop: currentHop } = source
  if (call.operation === 'cancel') {
    if (!ownerOnly) {
      const target = getReservation(local, call.task_id)
      if (target && target.category !== 'followup') {
        throw new Error('schedule_owner_required: only follow-up timers can be cancelled here')
      }
    }
    const cancelled = cancelReservation(local, call.task_id, consumeApproval, source.task)
    clearDeferredPresetSchedule(local, call.task_id)
    return cancelled
  }
  if (call.operation === 'update') {
    const input = v.parse(UpdateSchema, call)
    const target = getReservation(local, input.task_id)
    if (!target) return { status: 'not_found' }
    if (!ownerOnly && target.category !== 'followup') {
      throw new Error('schedule_owner_required: current execution must contain only owner input')
    }
    if (!ownerOnly && target.state === 'cancelled') {
      throw new Error('schedule_owner_required: only the owner can bring a cancelled timer back')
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
      ? {
          ...result,
          task: { ...scheduleReceipt(result.task), ...nextRun(result.task.nextDue, timezone) },
        }
      : result
  }
  const input = v.parse(CreateSchema, call)
  if (!ownerOnly && input.schedule.kind !== 'once') {
    throw new Error('schedule_owner_required: current execution must contain only owner input')
  }
  const args = JSON.stringify(input)
  const replay = reservationReplay(local, source.task, args)
  if (replay) return { ...scheduleReceipt(replay), ...nextRun(replay.nextDue, timezone) }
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
  const task = insertReservation(
    local,
    {
      sourceTask: source.task,
      sourceEntry: source.entry,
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
  return { ...scheduleReceipt(task), ...nextRun(task.nextDue, timezone) }
}

/** Acts on reservations as the owner asked in a workspace message. They run in the direct chat. */
export async function scheduleFromWorkspace(
  local: LocalDb,
  storage: DurableObjectStorage,
  messageId: string,
  input: unknown,
  timezone: string | undefined,
  checkAllowed: () => void,
): Promise<unknown> {
  const call = v.parse(ScheduleCallSchema, input)
  checkAllowed()
  if (call.operation === 'list') return readSchedules(local, call, timezone)
  const task = `workspace:${messageId}:${await sha256Hex(JSON.stringify(call))}`
  await armScheduling(storage)
  checkAllowed()
  const result = changeSchedule(local, call, { ownerOnly: true, hop: 0, task, entry: 0 }, timezone)
  await rearmScheduling(local, storage)
  return result
}

export async function mutateSchedule(
  local: LocalDb,
  harness: Harness,
  call: ScheduleChange,
  api: Pick<ToolExecutionApi, 'taskId' | 'conversationId'>,
  invocation: Context,
  checkAllowed: () => void,
  consumeApproval?: () => void,
  resume?: MutationResume,
  timezone?: string,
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
  const { run } = live
  return harness.commit(async (tx) => {
    const current = await tx.doc(LiveDoc, ROOT_CONVERSATION_ID)
    if (!isSameExecution(current, run, api.taskId)) throw new Error('schedule_execution_changed')
    invocation.abortSignal?.throwIfAborted()
    checkAllowed()
    return changeSchedule(
      local,
      call,
      {
        ownerOnly,
        hop: currentHop,
        task: String(api.taskId),
        entry: Math.max(...inputs.map((entry) => entry.id)),
      },
      timezone,
      consumeApproval,
    )
  }, invocation)
}

export function nextRun(nextDue: number | null | undefined, timezone = 'UTC') {
  return typeof nextDue === 'number' ? { nextRun: localTime(nextDue, timezone) } : {}
}

export function readSchedules(
  local: LocalDb,
  call: Extract<ScheduleCall, { operation: 'list' }>,
  timezone?: string,
) {
  const page = listReservations(local, call.filter, call.cursor)
  const listed = page.tasks.map((task) => ({ ...task, ...nextRun(task.nextDue, timezone) }))
  const tasks = toolPage(listed, { tasks: [], nextCursor: page.tasks[0]?.taskId })
  const nextCursor = tasks.length < page.tasks.length ? tasks.at(-1)?.taskId : page.nextCursor
  return { tasks, nextCursor }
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

function scheduledDraft(task: ScheduledTask, occurrence: ScheduledOccurrence): SubmissionDraft {
  const transcriptReview = task.instruction.includes('transcript-healthcheck')
  const instruction = transcriptReview
    ? task.instruction.replace(
        'Propose concrete improvements via send_outbox only if',
        'Propose concrete improvements only if',
      )
    : task.instruction
  const proposalGuide = transcriptReview
    ? '\nFor transcript-healthcheck, write operator-facing replies, reasons, labels and questions in Japanese unless the operator requested another language. For instruction additions, inspect_agent then call update_agent_config with target, expectedVersion, reason and choices ONLY. Give evidence in reason and the exact instruction in each detail. This requests approval without writing. Never use send_outbox for instruction additions: its answers cannot apply edits. Reserve send_outbox for other proposals. Never apply changes on this wake.'
    : ''
  return {
    type: 'input',
    requestId: occurrence.id,
    whenBusy: 'followUp',
    content: `[Scheduled ${task.category} ${task.id}; nominal time ${new Date(occurrence.nominalAt).toISOString()}; follow-up hop ${task.followupHop}/${MAX_FOLLOWUP_HOPS}. This is scheduled work, not a new owner message. Call send_outbox only if there is an actionable alert or result for the operator; otherwise finish silently without notifying. The operator reads what you send as your message in this chat, so after sending it end with no further text. Schedule a one-time follow-up (kind: 'once'), within the hop limit, only when the task below is not finished and has to be looked at again; a reminder is finished once it is sent. Do not create recurring schedules without owner instruction.]\n${instruction}${proposalGuide}`,
    entry: {
      kind: 'kodama.scheduled-message',
      data: { taskId: task.id, nominalAt: occurrence.nominalAt, hop: task.followupHop },
    },
  }
}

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
    if (occurrence.id !== scheduledRequestId(task.id, occurrence.nominalAt)) continue
    let started = occurrence.admissionStarted
    try {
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
              deferOccurrence(local, occurrence, Date.now() + 5_000)
              return true
            }
            return false
          })
          if (deferred) continue
        }
        await prepare()
        const draft = scheduledDraft(task, occurrence)
        const input =
          task.category === 'followup' && task.sessionMode === 'resume'
            ? await resumeInput(harness, draft, task.sourceEntry, local)
            : draft
        await admit(input, {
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
        if (!started && (permanentRefusal(error) || occurrence.attempts >= 4))
          settleOccurrence(
            local,
            occurrence,
            permanentRefusal(error) ? 'admission_refused' : 'admission_retry_exhausted',
            Date.now(),
            true,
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

export interface SeedScheduledTaskInput {
  key: string
  schedule: v.InferOutput<typeof ScheduleSchema>
  instruction: string
  sessionMode?: 'new' | 'resume'
}

export interface SeedScheduledTasksOptions {
  deferActivation?: boolean
}

const DEFERRED_PRESET_SCHEDULES_KEY = 'kodama:deferred-preset-schedules'

function readDeferredPresetSchedules(local: LocalDb): Set<string> {
  return new Set(local.kv.get<string[]>(DEFERRED_PRESET_SCHEDULES_KEY) ?? [])
}

function writeDeferredPresetSchedules(local: LocalDb, ids: ReadonlySet<string>): void {
  if (ids.size === 0) local.kv.delete(DEFERRED_PRESET_SCHEDULES_KEY)
  else local.kv.put(DEFERRED_PRESET_SCHEDULES_KEY, [...ids])
}

function clearDeferredPresetSchedule(local: LocalDb, taskId: string): void {
  const deferred = readDeferredPresetSchedules(local)
  if (deferred.delete(taskId)) writeDeferredPresetSchedules(local, deferred)
}

export async function activateDeferredSeededTasks(
  local: LocalDb,
  storage: DurableObjectStorage,
  now = Date.now(),
): Promise<number> {
  const deferred = readDeferredPresetSchedules(local)
  if (deferred.size === 0) return 0
  let activated = 0
  for (const taskId of deferred) {
    const target = getReservation(local, taskId)
    if (!target || target.state !== 'paused') {
      deferred.delete(taskId)
      continue
    }
    const anchor = Math.max(now, target.cursor ?? target.rule.start - 1)
    const nextDue = nextAfter(target.rule, anchor)
    if (nextDue === undefined) {
      deferred.delete(taskId)
      continue
    }
    updateReservation(local, taskId, { action: 'resume', nextDue })
    deferred.delete(taskId)
    activated += 1
  }
  writeDeferredPresetSchedules(local, deferred)
  if (activated > 0) {
    await armScheduling(storage)
    await rearmScheduling(local, storage)
  }
  return activated
}

export async function seedScheduledTasks(
  local: LocalDb,
  storage: DurableObjectStorage,
  tasks: readonly SeedScheduledTaskInput[],
  now = Date.now(),
  options?: SeedScheduledTasksOptions,
): Promise<{ seeded: number; skipped: number }> {
  let seeded = 0
  let skipped = 0
  const deferActivation = options?.deferActivation ?? false
  const deferred = readDeferredPresetSchedules(local)
  try {
    for (const item of tasks) {
      const schedule = v.parse(ScheduleSchema, item.schedule)
      const sessionMode = item.sessionMode ?? 'new'
      const args = JSON.stringify({
        schedule,
        instruction: item.instruction,
        session_mode: sessionMode,
      })
      const result = upsertSeededReservation(
        local,
        {
          sourceTask: item.key,
          arguments: args,
          instruction: item.instruction,
          resolveSchedule: () => {
            const rule = normalizeSchedule(schedule, now)
            const first = nextAfter(rule, rule.start - 1)
            if (first === undefined) throw new TypeError('schedule_empty')
            return { rule, nextDue: first }
          },
          sessionMode,
          deferActivation,
          isDeferred: (taskId) => deferred.has(taskId),
        },
        now,
      )
      local.kv.put(`kodama:preset-schedule:${item.key}`, result.task.id)
      if (result.deferred) deferred.add(result.task.id)
      else deferred.delete(result.task.id)
      writeDeferredPresetSchedules(local, deferred)
      if (result.seeded) seeded += 1
      else skipped += 1
    }
  } finally {
    if (!deferActivation && (seeded > 0 || skipped > 0)) {
      await armScheduling(storage)
      await rearmScheduling(local, storage)
    }
  }
  return { seeded, skipped }
}

export interface DirectScheduleManageInput {
  sourceKey: string
  operation: 'create' | 'pause' | 'resume' | 'edit' | 'cancel'
  taskId?: string
  schedule?: v.InferOutput<typeof ScheduleSchema>
  instruction?: string
  sessionMode?: 'new' | 'resume'
}

export interface DirectScheduleManageResult {
  status: string
  taskId?: string
  nextDue?: number | null | undefined
}

export async function manageScheduledTaskDirect(
  local: LocalDb,
  storage: DurableObjectStorage,
  input: DirectScheduleManageInput,
  now = Date.now(),
): Promise<DirectScheduleManageResult> {
  if (input.operation === 'cancel') {
    if (!input.taskId) throw new TypeError('manage_agent_schedule cancel requires taskId')
    const result = cancelReservation(local, input.taskId, undefined, input.sourceKey)
    clearDeferredPresetSchedule(local, input.taskId)
    await rearmScheduling(local, storage)
    return { status: result.status, taskId: input.taskId }
  }
  if (input.operation === 'create') {
    if (!input.schedule || !input.instruction) {
      throw new TypeError('manage_agent_schedule create requires schedule and instruction')
    }
    const schedule = v.parse(ScheduleSchema, input.schedule)
    const args = JSON.stringify({
      schedule,
      instruction: input.instruction,
      session_mode: input.sessionMode ?? 'new',
    })
    const replay = reservationReplay(local, input.sourceKey, args)
    if (replay) {
      await armScheduling(storage)
      await rearmScheduling(local, storage)
      return { status: replay.state, taskId: replay.id, nextDue: replay.nextDue }
    }
    const rule = normalizeSchedule(schedule, now)
    const first = nextAfter(rule, rule.start - 1)
    if (first === undefined) throw new TypeError('schedule_empty')
    const inserted = insertReservation(
      local,
      {
        sourceTask: input.sourceKey,
        sourceEntry: 0,
        arguments: args,
        instruction: input.instruction,
        rule,
        nextDue: first,
        category: 'schedule',
        followupHop: 0,
        sessionMode: input.sessionMode ?? 'new',
      },
      now,
    )
    await armScheduling(storage)
    await rearmScheduling(local, storage)
    return { status: inserted.state, taskId: inserted.id, nextDue: inserted.nextDue }
  }
  if (!input.taskId) throw new TypeError(`manage_agent_schedule ${input.operation} requires taskId`)
  const target = getReservation(local, input.taskId)
  if (!target) return { status: 'not_found' }
  const rule = input.schedule
    ? normalizeSchedule(v.parse(ScheduleSchema, input.schedule), now)
    : undefined
  let nextDue: number | null | undefined = undefined
  if (rule) {
    const first = nextAfter(rule, rule.start - 1)
    if (first === undefined) throw new TypeError('schedule_empty')
    nextDue = first
  } else if (input.operation === 'resume') {
    const anchor = Math.max(now, target.cursor ?? target.rule.start - 1)
    const resumed = nextAfter(target.rule, anchor)
    if (resumed === undefined) throw new TypeError('schedule_empty')
    nextDue = resumed
  }
  const updated = updateReservation(local, input.taskId, {
    action: input.operation,
    ...(input.instruction === undefined ? {} : { instruction: input.instruction }),
    ...(rule === undefined ? {} : { rule }),
    ...(nextDue === undefined ? {} : { nextDue }),
    ...(input.sessionMode === undefined ? {} : { sessionMode: input.sessionMode }),
  })
  if (input.operation === 'pause' || input.operation === 'resume') {
    clearDeferredPresetSchedule(local, input.taskId)
  }
  await armScheduling(storage)
  await rearmScheduling(local, storage)
  return { status: updated.status, taskId: input.taskId, nextDue: updated.task?.nextDue }
}
