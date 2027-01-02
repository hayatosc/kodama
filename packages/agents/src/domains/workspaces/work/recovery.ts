import type { Harness } from '@earendil-works/pi-durable'
import type { DeferredCallView, SubmissionStatus, WorkStatus } from '../../../protocol.ts'
import { setAlarmNoLaterThan } from '../../agent/runtime/alarms.ts'
import { appliedVersion } from '../../agent/runtime/config-apply.ts'
import { isIdle } from '../../agent/runtime/harness.ts'
import { nextQueuedInboxWake, pendingInboxEvents } from '../../object-storage/inbox.ts'
import type { LocalDb } from '../../object-storage/db.ts'
import type { ManagementCall } from '../../registry/call.ts'
import { findAgentById } from '../../registry/registry-db.ts'
import {
  finishWorkOperation,
  getWork,
  listPendingWorkOperations,
  type WorkRecord,
} from '../../registry/work-db.ts'
import { workObjectAgentId, workObjectWorkId } from '../../../protocol/object-names.ts'
import { parseSavedWorkInput } from './config.ts'

interface WorkRecoveryDeps {
  ctx: DurableObjectState
  call: () => ManagementCall
  local: () => Promise<LocalDb>
  harness: () => Promise<Harness>
  link: (work: WorkRecord) => Promise<void>
  invalidateWork: (workspaceId: string, workId: string) => Promise<void>
  abandonSubmission: (
    workId: string,
    action: string,
    requestId: string,
    error: string,
  ) => Promise<boolean>
  transition: (
    work: WorkRecord,
    status: WorkStatus,
    submissionId?: number,
    error?: string,
  ) => Promise<WorkRecord | undefined>
  internalSubmission: (
    requestId: string,
    harness?: Harness,
  ) => Promise<SubmissionStatus | undefined>
  deferredCalls: () => Promise<DeferredCallView[]>
  applyWorkConfig: (work: WorkRecord) => Promise<{ ok: true } | { ok: false; error: string }>
  submitWorkMessage: (
    requestId: string,
    content: string,
    mode: 'followUp' | 'steer',
    data: Record<string, unknown>,
  ) => Promise<unknown>
  completeReport: (
    work: WorkRecord,
    answerEntryId: number | undefined,
    harness?: Harness,
  ) => Promise<void>
}

export class WorkRecovery {
  readonly #deps: WorkRecoveryDeps

  constructor(deps: WorkRecoveryDeps) {
    this.#deps = deps
  }

  async run(harness?: Harness): Promise<void> {
    const name = this.#deps.ctx.id.name
    if (name === undefined) return
    const workId = workObjectWorkId(name)
    let work = await getWork(this.#deps.call().db, workId)
    if (work === undefined) return
    await this.#deps.link(work)
    if (this.#deps.ctx.storage.kv.get<boolean>('work:invalidatePending') === true) {
      await this.#deps.invalidateWork(work.workspaceId, workId)
    }
    const pendingOps = await listPendingWorkOperations(this.#deps.call().db, workId)
    const decisionOp = pendingOps.find((operation) => operation.action === 'resolve')
    if (decisionOp !== undefined) {
      await setAlarmNoLaterThan(this.#deps.ctx.storage, 'recovery', Date.now())
      return
    }
    if (this.#deps.ctx.storage.kv.get<string>('work:pendingDecision') !== undefined) {
      await setAlarmNoLaterThan(this.#deps.ctx.storage, 'recovery', Date.now() + 500)
      return
    }
    if (this.#deps.ctx.storage.kv.get<boolean>('work:resuming') === true) {
      if (work.status === 'paused' || work.status === 'cancelled') {
        this.#deps.ctx.storage.kv.delete('work:resuming')
        return
      }
      const resumeId = this.#deps.ctx.storage.kv.get<string>('work:lastRequestId')
      const submission =
        resumeId === undefined ? undefined : await this.#deps.internalSubmission(resumeId, harness)
      if (submission?.status === 'unanswered') {
        this.#deps.ctx.storage.kv.delete('work:resuming')
        await this.#deps.transition(work, 'failed', undefined, submission.reason)
        return
      }
      if (submission?.status !== 'done') {
        const local = await this.#deps.local()
        const pendingCalls = (await this.#deps.deferredCalls()).filter(
          (call) => call.state === 'pending' && call.expiresAt > Date.now(),
        )
        if (submission === undefined) {
          const inboxWake = nextQueuedInboxWake(local)
          if (pendingInboxEvents(local, Date.now()).length > 0 || inboxWake !== undefined) {
            const expiry = pendingCalls.reduce(
              (min, call) => Math.min(min, call.expiresAt),
              Infinity,
            )
            await setAlarmNoLaterThan(
              this.#deps.ctx.storage,
              'recovery',
              Math.min(expiry, inboxWake ?? Date.now() + 500),
            )
            return
          }
          this.#deps.ctx.storage.kv.delete('work:resuming')
          if (pendingCalls.length === 0) {
            await this.#deps.transition(work, 'failed', undefined, 'work_deferred_expired')
            return
          }
          const status =
            work.status === 'waiting_input' || work.status === 'waiting_approval'
              ? work.status
              : pendingCalls.some((call) => call.prompt?.kind === 'question')
                ? 'waiting_input'
                : 'waiting_approval'
          if (work.status !== status) await this.#deps.transition(work, status)
          const expiry = pendingCalls.reduce((min, call) => Math.min(min, call.expiresAt), Infinity)
          if (Number.isFinite(expiry)) {
            await setAlarmNoLaterThan(this.#deps.ctx.storage, 'recovery', expiry)
          }
          return
        }
        const expiry = pendingCalls.reduce((min, call) => Math.min(min, call.expiresAt), Infinity)
        const inboxWake = nextQueuedInboxWake(local) ?? Infinity
        const wake = Math.min(expiry, inboxWake)
        await setAlarmNoLaterThan(
          this.#deps.ctx.storage,
          'recovery',
          Number.isFinite(wake) ? wake : Date.now() + 60_000,
        )
        return
      }
      this.#deps.ctx.storage.kv.delete('work:resuming')
    }
    if (work.status === 'waiting_approval' || work.status === 'waiting_input') {
      const pendingCalls = (await this.#deps.deferredCalls()).filter(
        (call) => call.state === 'pending',
      )
      if (pendingCalls.length === 0) {
        await this.#deps.transition(work, 'failed', undefined, 'work_deferred_expired')
        return
      }
      const expiry = pendingCalls.reduce((min, call) => Math.min(min, call.expiresAt), Infinity)
      if (Number.isFinite(expiry)) {
        await setAlarmNoLaterThan(this.#deps.ctx.storage, 'recovery', expiry)
      }
      return
    }
    if (work.status !== 'running') return
    const requestId = this.#deps.ctx.storage.kv.get<string>('work:lastRequestId')
    const matchingOp =
      requestId === undefined
        ? undefined
        : pendingOps.find((op) => {
            const stable =
              op.action === 'resume'
                ? `resume-${op.requestId}`
                : op.action === 'retry'
                  ? `retry-${op.requestId}`
                  : op.action === 'followup'
                    ? op.requestId
                    : ''
            return stable === requestId
          })
    if (requestId !== undefined && matchingOp !== undefined) {
      if (this.#deps.ctx.storage.kv.get<boolean>(`work:submitted:${requestId}`) === true) {
        await finishWorkOperation(
          this.#deps.call().db,
          workId,
          matchingOp.requestId,
          JSON.stringify({ workId, status: work.status, revision: work.revision }),
        )
      } else {
        const input = parseSavedWorkInput(
          this.#deps.ctx.storage.kv.get<string>('work:lastInput'),
          requestId,
        )
        if (input !== undefined) {
          const { content, mode, data } = input
          this.#deps.ctx.waitUntil(
            (async () => {
              const agentId = workObjectAgentId(this.#deps.ctx.id.name ?? '')
              const agent = await findAgentById(this.#deps.call().db, agentId)
              const applied = await appliedVersion(this.#deps.ctx.storage)
              if (agent === undefined || applied !== agent.appliedVersion) {
                const configured = await this.#deps.applyWorkConfig(work)
                if (!configured.ok) {
                  await finishWorkOperation(
                    this.#deps.call().db,
                    workId,
                    matchingOp.requestId,
                    JSON.stringify({ workId, status: 'failed', revision: work.revision }),
                  )
                  return
                }
              }
              try {
                await this.#deps.submitWorkMessage(requestId, content, mode, data)
                this.#deps.ctx.storage.kv.put(`work:submitted:${requestId}`, true)
                await finishWorkOperation(
                  this.#deps.call().db,
                  workId,
                  matchingOp.requestId,
                  JSON.stringify({ workId, status: work.status, revision: work.revision }),
                )
              } catch (error) {
                const message = error instanceof Error ? error.message : String(error)
                if (
                  !(await this.#deps.abandonSubmission(
                    workId,
                    matchingOp.action,
                    requestId,
                    message,
                  ))
                ) {
                  return
                }
                const current = await getWork(this.#deps.call().db, workId)
                await finishWorkOperation(
                  this.#deps.call().db,
                  workId,
                  matchingOp.requestId,
                  JSON.stringify({
                    workId,
                    status: current?.status ?? work.status,
                    revision: current?.revision ?? work.revision,
                    error: message,
                  }),
                )
              }
            })(),
          )
        }
      }
      await setAlarmNoLaterThan(this.#deps.ctx.storage, 'recovery', Date.now() + 500)
      return
    }
    const pending = (await this.#deps.deferredCalls()).filter((call) => call.state === 'pending')
    if (pending.length > 0) {
      const local = await this.#deps.local()
      if (
        pendingInboxEvents(local, Date.now()).length > 0 ||
        !(await isIdle(harness ?? (await this.#deps.harness())))
      ) {
        await setAlarmNoLaterThan(this.#deps.ctx.storage, 'recovery', Date.now() + 500)
        return
      }
      const status = pending.some((call) => call.prompt?.kind === 'question')
        ? 'waiting_input'
        : 'waiting_approval'
      const next = await this.#deps.transition(work, status)
      if (next !== undefined) {
        const expiry = pending.reduce((min, call) => Math.min(min, call.expiresAt), Infinity)
        if (Number.isFinite(expiry)) {
          await setAlarmNoLaterThan(this.#deps.ctx.storage, 'recovery', expiry)
        }
      }
      return
    }
    if (
      work.reportText !== undefined &&
      (work.reportState === 'pending' || work.reportState === 'retryable')
    ) {
      const nextAt = this.#deps.ctx.storage.kv.get<number>('work:reportNextAt')
      if (work.reportState === 'retryable' && nextAt !== undefined && Date.now() < nextAt) {
        await setAlarmNoLaterThan(this.#deps.ctx.storage, 'recovery', nextAt)
        return
      }
      await this.#deps.completeReport(work, undefined, harness)
      return
    }
    if (requestId === undefined) return
    if (!(await isIdle(harness ?? (await this.#deps.harness())))) return
    work = await getWork(this.#deps.call().db, workId)
    if (work === undefined || work.status !== 'running') return
    const submission = await this.#deps.internalSubmission(requestId, harness)
    if (submission === undefined) {
      await setAlarmNoLaterThan(this.#deps.ctx.storage, 'recovery', Date.now() + 500)
      return
    }
    if (submission.status === 'unanswered') {
      await this.#deps.transition(work, 'failed', undefined, submission.reason)
      return
    }
    if (submission.status !== 'done') return
    work = await getWork(this.#deps.call().db, workId)
    if (work === undefined || work.status !== 'running') return
    await this.#deps.completeReport(work, submission.answerEntryId, harness)
  }
}
