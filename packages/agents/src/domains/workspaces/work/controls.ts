import { getWork } from '../../registry/work-db.ts'
import { setAlarmNoLaterThan } from '../../agent/runtime/alarms.ts'
import { workspaceObjectName } from '../../../protocol/object-names.ts'
import type {
  WorkControlRequest,
  WorkFollowUpRequest,
  WorkStatus,
  WorkView,
} from '../../../protocol.ts'
import type { WorkDeps } from './object.ts'

function expectSubmission(
  ctx: DurableObjectState,
  requestId: string,
  input: { content: string; mode: 'followUp' | 'steer'; data: Record<string, unknown> },
): void {
  const kv = ctx.storage.kv
  const previous = kv.get<string>('work:lastRequestId')
  if (previous === undefined) kv.delete('work:previousRequestId')
  else if (previous !== requestId) kv.put('work:previousRequestId', previous)
  kv.put('work:lastRequestId', requestId)
  kv.put('work:lastInput', JSON.stringify({ requestId, ...input }))
}

// An operation that never reached the harness must not leave the work waiting for its answer.
// Returns false when the harness did accept it, so the caller keeps the operation recoverable.
export async function abandonSubmission(
  deps: WorkDeps,
  workId: string,
  action: string,
  requestId: string,
  error: string,
): Promise<boolean> {
  const kv = deps.ctx.storage.kv
  if (kv.get<string>('work:lastRequestId') !== requestId) return true
  if (kv.get<boolean>(`work:submitted:${requestId}`) === true) return false
  if ((await deps.internalSubmission(requestId)) !== undefined) return false
  const work = await getWork(deps.call().db, workId)
  const previous = kv.get<string>('work:previousRequestId')
  if (previous === undefined) kv.delete('work:lastRequestId')
  else kv.put('work:lastRequestId', previous)
  kv.delete('work:previousRequestId')
  if (work?.status !== 'running') return true
  if (action === 'retry') {
    await deps.transition(work, 'failed', undefined, error)
  } else if (action === 'resume') {
    await deps.transition(work, 'paused')
    deps.ctx.waitUntil(cancelUnlessSuperseded(deps, nextCancelEpoch(deps.ctx)))
  }
  await setAlarmNoLaterThan(deps.ctx.storage, 'recovery', Date.now() + 500)
  return true
}

export async function followUpWork(
  deps: WorkDeps,
  workId: string,
  request: WorkFollowUpRequest,
  recovering: boolean,
): Promise<WorkView> {
  const work = await deps.memberWork(workId)
  if (work.reportState === 'pending' || work.reportState === 'retryable') {
    throw new Error('work_report_posting')
  }
  if (work.status === 'paused') throw new Error('work_paused')
  if (work.status === 'waiting_approval') throw new Error('work_waiting_approval')
  if (work.status !== 'running' && work.status !== 'waiting_input') {
    throw new Error('work_not_running')
  }
  const input = {
    content: request.content,
    mode: request.mode,
    data: { workId: work.workId, workspaceId: work.workspaceId, operation: request.mode },
  }
  expectSubmission(deps.ctx, request.requestId, input)
  const next =
    recovering && work.status === 'running' ? work : await deps.transition(work, 'running')
  if (next === undefined) throw new Error('work_conflict')
  await setAlarmNoLaterThan(deps.ctx.storage, 'recovery', Date.now() + 500)
  await deps.submitWorkMessage(request.requestId, input.content, input.mode, input.data)
  deps.ctx.storage.kv.put(`work:submitted:${request.requestId}`, true)
  await invalidateWork(deps, work.workspaceId, workId)
  return (await getWork(deps.call().db, workId)) ?? next
}

export async function invalidateWork(
  deps: WorkDeps,
  workspaceId: string,
  workId: string,
): Promise<void> {
  try {
    await deps.env.AGENTS.getByName(workspaceObjectName(workspaceId)).workspaceInvalidateWork(
      workId,
    )
    deps.ctx.storage.kv.delete('work:invalidatePending')
  } catch {
    deps.ctx.storage.kv.put('work:invalidatePending', true)
    await setAlarmNoLaterThan(deps.ctx.storage, 'recovery', Date.now() + 500)
  }
}

export function nextCancelEpoch(ctx: DurableObjectState): number {
  const next = (ctx.storage.kv.get<number>('work:cancelEpoch') ?? 0) + 1
  ctx.storage.kv.put('work:cancelEpoch', next)
  return next
}

function cancelUnlessSuperseded(deps: WorkDeps, epoch: number): Promise<void> {
  return deps.cancel(() => deps.ctx.storage.kv.get<number>('work:cancelEpoch') === epoch)
}

export async function pauseWork(deps: WorkDeps, workId: string): Promise<WorkView> {
  const work = await deps.memberWork(workId)
  if (work.reportState === 'pending' || work.reportState === 'retryable') {
    throw new Error('work_report_posting')
  }
  if (work.status === 'paused') return work
  if (work.status === 'completed' || work.status === 'failed' || work.status === 'cancelled') {
    throw new Error('work_terminal')
  }
  deps.ctx.storage.kv.put('work:pausedFrom', work.status)
  const paused = await deps.transition(work, 'paused')
  if (paused === undefined) throw new Error('work_conflict')
  if (work.status === 'running') {
    const epoch = nextCancelEpoch(deps.ctx)
    deps.ctx.waitUntil(cancelUnlessSuperseded(deps, epoch))
  }
  return paused
}

export async function resumeWork(
  deps: WorkDeps,
  workId: string,
  request: WorkControlRequest,
  recovering: boolean,
): Promise<WorkView> {
  const work = await deps.memberWork(workId)
  const resumeRequestId = `resume-${request.requestId}`
  if (
    recovering &&
    (work.status === 'waiting_approval' || work.status === 'waiting_input') &&
    deps.ctx.storage.kv.get<string>('work:lastRequestId') === resumeRequestId
  ) {
    return work
  }
  if (work.status === 'running' && !recovering) return work
  if (work.status !== 'paused' && !(recovering && work.status === 'running'))
    throw new Error('work_not_paused')
  const pausedFrom = deps.ctx.storage.kv.get<WorkStatus>('work:pausedFrom')
  const pending = (await deps.deferredCalls()).filter((call) => call.state === 'pending')
  const target: WorkStatus =
    pausedFrom === 'waiting_approval' && pending.some((call) => call.prompt?.kind !== 'question')
      ? 'waiting_approval'
      : pausedFrom === 'waiting_input' && pending.some((call) => call.prompt?.kind === 'question')
        ? 'waiting_input'
        : 'running'
  const requestId = resumeRequestId
  const input = {
    content:
      '[Resume the paused work. Continue from the persisted conversation; do not repeat completed side effects.]',
    mode: 'followUp' as const,
    data: { workId: work.workId, workspaceId: work.workspaceId, operation: 'resume' },
  }
  nextCancelEpoch(deps.ctx)
  expectSubmission(deps.ctx, requestId, input)
  const next = recovering && work.status === 'running' ? work : await deps.transition(work, target)
  if (next === undefined) throw new Error('work_conflict')
  if (target !== 'running') return next
  await setAlarmNoLaterThan(deps.ctx.storage, 'recovery', Date.now() + 500)
  await deps.submitWorkMessage(requestId, input.content, input.mode, input.data)
  deps.ctx.storage.kv.put(`work:submitted:${requestId}`, true)
  return (await getWork(deps.call().db, workId)) ?? next
}

export async function stopWork(deps: WorkDeps, workId: string): Promise<WorkView> {
  const work = await deps.memberWork(workId)
  if (work.reportState === 'pending' || work.reportState === 'retryable') {
    throw new Error('work_report_posting')
  }
  if (work.status === 'cancelled') return work
  if (work.status === 'completed' || work.status === 'failed') throw new Error('work_terminal')
  const cancelled = await deps.transition(work, 'cancelled')
  if (cancelled === undefined) {
    const current = await getWork(deps.call().db, workId)
    if (current?.status === 'cancelled') return current
    throw new Error('work_conflict')
  }
  const epoch = nextCancelEpoch(deps.ctx)
  deps.ctx.waitUntil(cancelUnlessSuperseded(deps, epoch))
  return cancelled
}

export async function retryWork(
  deps: WorkDeps,
  workId: string,
  request: WorkControlRequest,
  recovering: boolean,
  preparedContent?: string,
): Promise<WorkView> {
  const work = await deps.memberWork(workId)
  if (work.reportState === 'pending' || work.reportState === 'retryable') {
    throw new Error('work_report_posting')
  }
  if (work.status !== 'failed' && !(recovering && work.status === 'running'))
    throw new Error('work_not_failed')
  const requestId = `retry-${request.requestId}`
  const input = {
    content: preparedContent ?? (await deps.workPromptContent(work, true)),
    mode: 'followUp' as const,
    data: { workId: work.workId, workspaceId: work.workspaceId, operation: 'retry' },
  }
  nextCancelEpoch(deps.ctx)
  expectSubmission(deps.ctx, requestId, input)
  const next =
    recovering && work.status === 'running' ? work : await deps.transition(work, 'running')
  if (next === undefined) throw new Error('work_conflict')
  const configured = (await getWork(deps.call().db, workId)) ?? next
  const configuredResult = await deps.applyWorkConfig(configured)
  if (!configuredResult.ok) throw new Error(configuredResult.error)
  await setAlarmNoLaterThan(deps.ctx.storage, 'recovery', Date.now() + 500)
  await deps.submitWorkMessage(requestId, input.content, input.mode, input.data)
  deps.ctx.storage.kv.put(`work:submitted:${requestId}`, true)
  return (await getWork(deps.call().db, workId)) ?? configured
}
