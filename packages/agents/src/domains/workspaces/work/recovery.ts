import type { Harness } from '@earendil-works/pi-durable'
import { setAlarmNoLaterThan } from '../../agent/runtime/alarms.ts'
import { appliedVersion } from '../../agent/runtime/config-apply.ts'
import { isIdle } from '../../agent/runtime/harness.ts'
import { nextQueuedInboxWake, pendingInboxEvents } from '../../object-storage/inbox.ts'
import { findAgentById } from '../../registry/registry-db.ts'
import { finishWorkOperation, getWork, listPendingWorkOperations } from '../../registry/work-db.ts'
import { workObjectAgentId, workObjectWorkId } from '../../../protocol/object-names.ts'
import { parseSavedWorkInput } from './config.ts'
import { abandonSubmission, invalidateWork } from './controls.ts'
import type { WorkDeps } from './object.ts'
import { completeWorkReport } from './report-completion.ts'

export async function recoverWork(deps: WorkDeps, harness?: Harness): Promise<void> {
  const name = deps.ctx.id.name
  if (name === undefined) return
  const workId = workObjectWorkId(name)
  let work = await getWork(deps.call().db, workId)
  if (work === undefined) return
  await deps.link(work)
  if (deps.ctx.storage.kv.get<boolean>('work:invalidatePending') === true) {
    await invalidateWork(deps, work.workspaceId, workId)
  }
  const pendingOps = await listPendingWorkOperations(deps.call().db, workId)
  const decisionOp = pendingOps.find((operation) => operation.action === 'resolve')
  if (decisionOp !== undefined) {
    await setAlarmNoLaterThan(deps.ctx.storage, 'recovery', Date.now())
    return
  }
  if (deps.ctx.storage.kv.get<string>('work:pendingDecision') !== undefined) {
    await setAlarmNoLaterThan(deps.ctx.storage, 'recovery', Date.now() + 500)
    return
  }
  if (deps.ctx.storage.kv.get<boolean>('work:resuming') === true) {
    if (work.status === 'paused' || work.status === 'cancelled') {
      deps.ctx.storage.kv.delete('work:resuming')
      return
    }
    const resumeId = deps.ctx.storage.kv.get<string>('work:lastRequestId')
    const submission =
      resumeId === undefined ? undefined : await deps.internalSubmission(resumeId, harness)
    if (submission?.status === 'unanswered') {
      deps.ctx.storage.kv.delete('work:resuming')
      await deps.transition(work, 'failed', undefined, submission.reason)
      return
    }
    if (submission?.status !== 'done') {
      const local = await deps.local()
      const pendingCalls = (await deps.deferredCalls()).filter(
        (call) => call.state === 'pending' && call.expiresAt > Date.now(),
      )
      if (submission === undefined) {
        const inboxWake = nextQueuedInboxWake(local)
        if (pendingInboxEvents(local, Date.now()).length > 0 || inboxWake !== undefined) {
          const expiry = pendingCalls.reduce((min, call) => Math.min(min, call.expiresAt), Infinity)
          await setAlarmNoLaterThan(
            deps.ctx.storage,
            'recovery',
            Math.min(expiry, inboxWake ?? Date.now() + 500),
          )
          return
        }
        deps.ctx.storage.kv.delete('work:resuming')
        if (pendingCalls.length === 0) {
          await deps.transition(work, 'failed', undefined, 'work_deferred_expired')
          return
        }
        const status =
          work.status === 'waiting_input' || work.status === 'waiting_approval'
            ? work.status
            : pendingCalls.some((call) => call.prompt?.kind === 'question')
              ? 'waiting_input'
              : 'waiting_approval'
        if (work.status !== status) await deps.transition(work, status)
        const expiry = pendingCalls.reduce((min, call) => Math.min(min, call.expiresAt), Infinity)
        if (Number.isFinite(expiry)) {
          await setAlarmNoLaterThan(deps.ctx.storage, 'recovery', expiry)
        }
        return
      }
      const expiry = pendingCalls.reduce((min, call) => Math.min(min, call.expiresAt), Infinity)
      const inboxWake = nextQueuedInboxWake(local) ?? Infinity
      const wake = Math.min(expiry, inboxWake)
      await setAlarmNoLaterThan(
        deps.ctx.storage,
        'recovery',
        Number.isFinite(wake) ? wake : Date.now() + 60_000,
      )
      return
    }
    deps.ctx.storage.kv.delete('work:resuming')
  }
  if (work.status === 'waiting_approval' || work.status === 'waiting_input') {
    const pendingCalls = (await deps.deferredCalls()).filter((call) => call.state === 'pending')
    if (pendingCalls.length === 0) {
      await deps.transition(work, 'failed', undefined, 'work_deferred_expired')
      return
    }
    const expiry = pendingCalls.reduce((min, call) => Math.min(min, call.expiresAt), Infinity)
    if (Number.isFinite(expiry)) {
      await setAlarmNoLaterThan(deps.ctx.storage, 'recovery', expiry)
    }
    return
  }
  if (work.status !== 'running') return
  const requestId = deps.ctx.storage.kv.get<string>('work:lastRequestId')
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
    if (deps.ctx.storage.kv.get<boolean>(`work:submitted:${requestId}`) === true) {
      await finishWorkOperation(
        deps.call().db,
        workId,
        matchingOp.requestId,
        JSON.stringify({ workId, status: work.status, revision: work.revision }),
      )
    } else {
      const input = parseSavedWorkInput(
        deps.ctx.storage.kv.get<string>('work:lastInput'),
        requestId,
      )
      if (input !== undefined) {
        const { content, mode, data } = input
        deps.ctx.waitUntil(
          (async () => {
            const agentId = workObjectAgentId(deps.ctx.id.name ?? '')
            const agent = await findAgentById(deps.call().db, agentId)
            const applied = await appliedVersion(deps.ctx.storage)
            if (agent === undefined || applied !== agent.appliedVersion) {
              const configured = await deps.applyWorkConfig(work)
              if (!configured.ok) {
                await finishWorkOperation(
                  deps.call().db,
                  workId,
                  matchingOp.requestId,
                  JSON.stringify({ workId, status: 'failed', revision: work.revision }),
                )
                return
              }
            }
            try {
              await deps.submitWorkMessage(requestId, content, mode, data)
              deps.ctx.storage.kv.put(`work:submitted:${requestId}`, true)
              await finishWorkOperation(
                deps.call().db,
                workId,
                matchingOp.requestId,
                JSON.stringify({ workId, status: work.status, revision: work.revision }),
              )
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error)
              if (!(await abandonSubmission(deps, workId, matchingOp.action, requestId, message))) {
                return
              }
              const current = await getWork(deps.call().db, workId)
              await finishWorkOperation(
                deps.call().db,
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
    await setAlarmNoLaterThan(deps.ctx.storage, 'recovery', Date.now() + 500)
    return
  }
  const pending = (await deps.deferredCalls()).filter((call) => call.state === 'pending')
  if (pending.length > 0) {
    const local = await deps.local()
    if (
      pendingInboxEvents(local, Date.now()).length > 0 ||
      !(await isIdle(harness ?? (await deps.harness())))
    ) {
      await setAlarmNoLaterThan(deps.ctx.storage, 'recovery', Date.now() + 500)
      return
    }
    const status = pending.some((call) => call.prompt?.kind === 'question')
      ? 'waiting_input'
      : 'waiting_approval'
    const next = await deps.transition(work, status)
    if (next !== undefined) {
      const expiry = pending.reduce((min, call) => Math.min(min, call.expiresAt), Infinity)
      if (Number.isFinite(expiry)) {
        await setAlarmNoLaterThan(deps.ctx.storage, 'recovery', expiry)
      }
    }
    return
  }
  if (
    work.reportText !== undefined &&
    (work.reportState === 'pending' || work.reportState === 'retryable')
  ) {
    const nextAt = deps.ctx.storage.kv.get<number>('work:reportNextAt')
    if (work.reportState === 'retryable' && nextAt !== undefined && Date.now() < nextAt) {
      await setAlarmNoLaterThan(deps.ctx.storage, 'recovery', nextAt)
      return
    }
    await completeWorkReport(deps, work, undefined, harness)
    return
  }
  if (requestId === undefined) return
  if (!(await isIdle(harness ?? (await deps.harness())))) return
  work = await getWork(deps.call().db, workId)
  if (work === undefined || work.status !== 'running') return
  const submission = await deps.internalSubmission(requestId, harness)
  if (submission === undefined) {
    await setAlarmNoLaterThan(deps.ctx.storage, 'recovery', Date.now() + 500)
    return
  }
  if (submission.status === 'unanswered') {
    await deps.transition(work, 'failed', undefined, submission.reason)
    return
  }
  if (submission.status !== 'done') return
  work = await getWork(deps.call().db, workId)
  if (work === undefined || work.status !== 'running') return
  await completeWorkReport(deps, work, submission.answerEntryId, harness)
}
