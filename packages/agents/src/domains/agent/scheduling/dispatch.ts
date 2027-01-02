import { MAX_FOLLOWUP_HOPS } from '../../../protocol/schedules.ts'
import type { Harness, SubmissionDraft } from '@earendil-works/pi-durable'
import { isBusyForNewSessionError } from '../chat/inbox.ts'
import type { AdmitOptions } from '../chat/inbox.ts'
import type { LocalDb } from '../../object-storage/db.ts'
import {
  claimOccurrence,
  deferOccurrence,
  dueReservations,
  markAdmissionStarted,
  pendingOccurrences,
  retainScheduledReceipts,
  retryOccurrence,
  scheduledRequestId,
  settleOccurrence,
} from '../../object-storage/scheduled-tasks.ts'
import type { ScheduledOccurrence, ScheduledTask } from '../../object-storage/scheduled-tasks.ts'
import { resumeInput } from '../runtime/background-context.ts'
import { isIdle } from '../runtime/harness.ts'
import { submissionOf } from '../runtime/views.ts'
import { latestAtOrBefore, nextAfter } from './schedule-spec.ts'
import { reconcileSchedules, rearmScheduling } from './reconcile.ts'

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
    content: `[Scheduled ${task.category} ${task.id}; nominal time ${new Date(occurrence.nominalAt).toISOString()}; follow-up hop ${task.followupHop}/${MAX_FOLLOWUP_HOPS}. This is scheduled work, not a new owner message. Call send_outbox only if there is an actionable alert or result for the operator; otherwise finish silently without notifying. You may schedule a one-time follow-up (kind: 'once') within the hop limit, but do not create recurring schedules without owner instruction.]\n${instruction}${proposalGuide}`,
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
