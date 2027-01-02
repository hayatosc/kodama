import type { AgentEnv } from '../../../env.ts'
import type { ManagementCall } from '../../registry/call.ts'
import type { WorkRecord } from '../../registry/work-db.ts'
import { getWork } from '../../registry/work-db.ts'
import { setAlarmNoLaterThan } from '../../agent/runtime/alarms.ts'
import { workspaceObjectName } from '../../../protocol/object-names.ts'
import type {
  DeferredCallView,
  WorkControlRequest,
  WorkFollowUpRequest,
  WorkStatus,
  WorkView,
} from '../../../protocol.ts'

type WorkOperationRun = (recovering: boolean, preparedContent?: string) => Promise<WorkView>
type WorkOperationPrepare = (before: WorkRecord) => Promise<string>

interface WorkControlsDeps {
  ctx: DurableObjectState
  env: AgentEnv
  call: () => ManagementCall
  memberWork: (workId: string) => Promise<WorkRecord>
  operate: (
    workId: string,
    requestId: string,
    action: string,
    payload: unknown,
    stableRequestId: string | undefined,
    run: WorkOperationRun,
    prepare?: WorkOperationPrepare,
  ) => Promise<WorkView>
  transition: (
    work: WorkRecord,
    status: WorkStatus,
    submissionId?: number,
    error?: string,
  ) => Promise<WorkRecord | undefined>
  internalSubmission: (requestId: string) => Promise<unknown>
  cancel: (shouldAbort?: () => boolean) => Promise<void>
  submitWorkMessage: (
    requestId: string,
    content: string,
    mode: 'followUp' | 'steer',
    data: Record<string, unknown>,
  ) => Promise<unknown>
  deferredCalls: () => Promise<DeferredCallView[]>
  applyWorkConfig: (
    work: WorkRecord,
    deferPending?: boolean,
  ) => Promise<{ ok: true } | { ok: false; error: string }>
  workPromptContent: (work: WorkRecord, retry: boolean) => Promise<string>
}

export class WorkControls {
  readonly #deps: WorkControlsDeps

  constructor(deps: WorkControlsDeps) {
    this.#deps = deps
  }

  async followUpWork(workId: string, request: WorkFollowUpRequest): Promise<WorkView> {
    const work = await this.#deps.memberWork(workId)
    return this.#deps.operate(
      work.workId,
      request.requestId,
      'followup',
      request,
      request.requestId,
      (recovering) => this.#followUpWorkInner(workId, request, recovering),
    )
  }

  async pauseWork(workId: string, request: WorkControlRequest): Promise<WorkView> {
    const work = await this.#deps.memberWork(workId)
    return this.#deps.operate(work.workId, request.requestId, 'pause', request, undefined, () =>
      this.#pauseWorkInner(workId, request),
    )
  }

  async resumeWork(workId: string, request: WorkControlRequest): Promise<WorkView> {
    const work = await this.#deps.memberWork(workId)
    return this.#deps.operate(
      work.workId,
      request.requestId,
      'resume',
      request,
      `resume-${request.requestId}`,
      (recovering) => this.#resumeWorkInner(workId, request, recovering),
    )
  }

  async stopWork(workId: string, request: WorkControlRequest): Promise<WorkView> {
    const work = await this.#deps.memberWork(workId)
    return this.#deps.operate(work.workId, request.requestId, 'stop', request, undefined, () =>
      this.#stopWorkInner(workId, request),
    )
  }

  async retryWork(workId: string, request: WorkControlRequest): Promise<WorkView> {
    const work = await this.#deps.memberWork(workId)
    return this.#deps.operate(
      work.workId,
      request.requestId,
      'retry',
      request,
      `retry-${request.requestId}`,
      (recovering, preparedContent) =>
        this.#retryWorkInner(workId, request, recovering, preparedContent),
      (before) => this.#deps.workPromptContent(before, true),
    )
  }

  #expectSubmission(
    requestId: string,
    input: { content: string; mode: 'followUp' | 'steer'; data: Record<string, unknown> },
  ): void {
    const kv = this.#deps.ctx.storage.kv
    const previous = kv.get<string>('work:lastRequestId')
    if (previous === undefined) kv.delete('work:previousRequestId')
    else if (previous !== requestId) kv.put('work:previousRequestId', previous)
    kv.put('work:lastRequestId', requestId)
    kv.put('work:lastInput', JSON.stringify({ requestId, ...input }))
  }

  // An operation that never reached the harness must not leave the work waiting for its answer.
  // Returns false when the harness did accept it, so the caller keeps the operation recoverable.
  async abandonSubmission(
    workId: string,
    action: string,
    requestId: string,
    error: string,
  ): Promise<boolean> {
    const kv = this.#deps.ctx.storage.kv
    if (kv.get<string>('work:lastRequestId') !== requestId) return true
    if (kv.get<boolean>(`work:submitted:${requestId}`) === true) return false
    if ((await this.#deps.internalSubmission(requestId)) !== undefined) return false
    const work = await getWork(this.#deps.call().db, workId)
    const previous = kv.get<string>('work:previousRequestId')
    if (previous === undefined) kv.delete('work:lastRequestId')
    else kv.put('work:lastRequestId', previous)
    kv.delete('work:previousRequestId')
    if (work?.status !== 'running') return true
    if (action === 'retry') {
      await this.#deps.transition(work, 'failed', undefined, error)
    } else if (action === 'resume') {
      await this.#deps.transition(work, 'paused')
      this.#deps.ctx.waitUntil(this.cancelUnlessSuperseded(this.nextCancelEpoch()))
    }
    await setAlarmNoLaterThan(this.#deps.ctx.storage, 'recovery', Date.now() + 500)
    return true
  }

  async #followUpWorkInner(
    workId: string,
    request: WorkFollowUpRequest,
    recovering = false,
  ): Promise<WorkView> {
    const work = await this.#deps.memberWork(workId)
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
    this.#expectSubmission(request.requestId, input)
    const next =
      recovering && work.status === 'running' ? work : await this.#deps.transition(work, 'running')
    if (next === undefined) throw new Error('work_conflict')
    await setAlarmNoLaterThan(this.#deps.ctx.storage, 'recovery', Date.now() + 500)
    await this.#deps.submitWorkMessage(request.requestId, input.content, input.mode, input.data)
    this.#deps.ctx.storage.kv.put(`work:submitted:${request.requestId}`, true)
    await this.invalidateWork(work.workspaceId, workId)
    return (await getWork(this.#deps.call().db, workId)) ?? next
  }

  async invalidateWork(workspaceId: string, workId: string): Promise<void> {
    try {
      await this.#deps.env.AGENTS.getByName(
        workspaceObjectName(workspaceId),
      ).workspaceInvalidateWork(workId)
      this.#deps.ctx.storage.kv.delete('work:invalidatePending')
    } catch {
      this.#deps.ctx.storage.kv.put('work:invalidatePending', true)
      await setAlarmNoLaterThan(this.#deps.ctx.storage, 'recovery', Date.now() + 500)
    }
  }

  nextCancelEpoch(): number {
    const next = (this.#deps.ctx.storage.kv.get<number>('work:cancelEpoch') ?? 0) + 1
    this.#deps.ctx.storage.kv.put('work:cancelEpoch', next)
    return next
  }

  cancelUnlessSuperseded(epoch: number): Promise<void> {
    return this.#deps.cancel(
      () => this.#deps.ctx.storage.kv.get<number>('work:cancelEpoch') === epoch,
    )
  }

  async #pauseWorkInner(workId: string, _request: WorkControlRequest): Promise<WorkView> {
    const work = await this.#deps.memberWork(workId)
    if (work.reportState === 'pending' || work.reportState === 'retryable') {
      throw new Error('work_report_posting')
    }
    if (work.status === 'paused') return work
    if (work.status === 'completed' || work.status === 'failed' || work.status === 'cancelled') {
      throw new Error('work_terminal')
    }
    this.#deps.ctx.storage.kv.put('work:pausedFrom', work.status)
    const paused = await this.#deps.transition(work, 'paused')
    if (paused === undefined) throw new Error('work_conflict')
    if (work.status === 'running') {
      const epoch = this.nextCancelEpoch()
      this.#deps.ctx.waitUntil(this.cancelUnlessSuperseded(epoch))
    }
    return paused
  }

  async #resumeWorkInner(
    workId: string,
    request: WorkControlRequest,
    recovering = false,
  ): Promise<WorkView> {
    const work = await this.#deps.memberWork(workId)
    const resumeRequestId = `resume-${request.requestId}`
    if (
      recovering &&
      (work.status === 'waiting_approval' || work.status === 'waiting_input') &&
      this.#deps.ctx.storage.kv.get<string>('work:lastRequestId') === resumeRequestId
    ) {
      return work
    }
    if (work.status === 'running' && !recovering) return work
    if (work.status !== 'paused' && !(recovering && work.status === 'running'))
      throw new Error('work_not_paused')
    const pausedFrom = this.#deps.ctx.storage.kv.get<WorkStatus>('work:pausedFrom')
    const pending = (await this.#deps.deferredCalls()).filter((call) => call.state === 'pending')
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
    this.nextCancelEpoch()
    this.#expectSubmission(requestId, input)
    const next =
      recovering && work.status === 'running' ? work : await this.#deps.transition(work, target)
    if (next === undefined) throw new Error('work_conflict')
    if (target !== 'running') return next
    await setAlarmNoLaterThan(this.#deps.ctx.storage, 'recovery', Date.now() + 500)
    await this.#deps.submitWorkMessage(requestId, input.content, input.mode, input.data)
    this.#deps.ctx.storage.kv.put(`work:submitted:${requestId}`, true)
    return (await getWork(this.#deps.call().db, workId)) ?? next
  }

  async #stopWorkInner(workId: string, _request: WorkControlRequest): Promise<WorkView> {
    const work = await this.#deps.memberWork(workId)
    if (work.reportState === 'pending' || work.reportState === 'retryable') {
      throw new Error('work_report_posting')
    }
    if (work.status === 'cancelled') return work
    if (work.status === 'completed' || work.status === 'failed') throw new Error('work_terminal')
    const cancelled = await this.#deps.transition(work, 'cancelled')
    if (cancelled === undefined) {
      const current = await getWork(this.#deps.call().db, workId)
      if (current?.status === 'cancelled') return current
      throw new Error('work_conflict')
    }
    const epoch = this.nextCancelEpoch()
    this.#deps.ctx.waitUntil(this.cancelUnlessSuperseded(epoch))
    return cancelled
  }

  async #retryWorkInner(
    workId: string,
    request: WorkControlRequest,
    recovering = false,
    preparedContent?: string,
  ): Promise<WorkView> {
    const work = await this.#deps.memberWork(workId)
    if (work.reportState === 'pending' || work.reportState === 'retryable') {
      throw new Error('work_report_posting')
    }
    if (work.status !== 'failed' && !(recovering && work.status === 'running'))
      throw new Error('work_not_failed')
    const requestId = `retry-${request.requestId}`
    const input = {
      content: preparedContent ?? (await this.#deps.workPromptContent(work, true)),
      mode: 'followUp' as const,
      data: { workId: work.workId, workspaceId: work.workspaceId, operation: 'retry' },
    }
    this.nextCancelEpoch()
    this.#expectSubmission(requestId, input)
    const next =
      recovering && work.status === 'running' ? work : await this.#deps.transition(work, 'running')
    if (next === undefined) throw new Error('work_conflict')
    const configured = (await getWork(this.#deps.call().db, workId)) ?? next
    const configuredResult = await this.#deps.applyWorkConfig(configured)
    if (!configuredResult.ok) throw new Error(configuredResult.error)
    await setAlarmNoLaterThan(this.#deps.ctx.storage, 'recovery', Date.now() + 500)
    await this.#deps.submitWorkMessage(requestId, input.content, input.mode, input.data)
    this.#deps.ctx.storage.kv.put(`work:submitted:${requestId}`, true)
    return (await getWork(this.#deps.call().db, workId)) ?? configured
  }
}
