import type {
  ResolveDeferredCallResponse,
  WorkAnswerRequest,
  WorkApprovalDecisionRequest,
  DeferredCallView,
  WorkStatus,
  WorkView,
} from '../../../protocol.ts'
import { stableArgsJson } from '../../../shared/stable-args-json.ts'
import { sha256Hex } from '../../../shared/hash.ts'
import { selectionNote } from '../../agent/approvals/choices.ts'
import { setAlarmNoLaterThan } from '../../agent/runtime/alarms.ts'
import type { ManagementCall } from '../../registry/call.ts'
import {
  finishWorkOperation,
  getWork,
  getWorkOperation,
  listPendingWorkOperations,
  reserveWorkOperation,
  type WorkRecord,
} from '../../registry/work-db.ts'

interface WorkDeferredResolutionDeps {
  ctx: DurableObjectState
  call: () => ManagementCall
  memberWork: (workId: string) => Promise<WorkRecord>
  deferredCalls: () => Promise<DeferredCallView[]>
  transition: (
    work: WorkView,
    status: WorkStatus,
    submissionId?: number,
    error?: string,
  ) => Promise<WorkRecord | undefined>
  resolveDeferredCall: (input: {
    approvalId: string
    decision: 'approve' | 'deny'
    selected?: number[]
    note?: string
  }) => Promise<ResolveDeferredCallResponse>
}

export class WorkDeferredResolution {
  readonly #deps: WorkDeferredResolutionDeps

  constructor(deps: WorkDeferredResolutionDeps) {
    this.#deps = deps
  }

  #validateDeferredRequest(
    work: WorkRecord,
    request: WorkApprovalDecisionRequest | WorkAnswerRequest,
    calls: DeferredCallView[],
    allowRunning = false,
  ) {
    if (
      !(allowRunning && work.status === 'running') &&
      work.status !== 'waiting_approval' &&
      work.status !== 'waiting_input'
    ) {
      throw new Error('work_not_waiting')
    }
    const call = calls.find((item) => item.approvalId === request.approvalId)
    if (call === undefined) throw new Error('approval_not_found')
    if (call.state !== 'pending') throw new Error('approval_not_pending')
    const isAnswer = !('decision' in request)
    if (isAnswer) {
      if (call.prompt?.kind !== 'question') throw new Error('work_approval_required')
      selectionNote(call.prompt, {
        approvalId: request.approvalId,
        decision: 'approve',
        ...(request.selected === undefined ? {} : { selected: request.selected }),
      })
      return { call, decision: 'approve' as const }
    }
    if (call.prompt !== undefined) {
      throw new Error(
        call.prompt.kind === 'question' ? 'work_question_required' : 'work_approval_required',
      )
    }
    selectionNote(undefined, {
      approvalId: request.approvalId,
      decision: request.decision,
      ...(request.note === undefined ? {} : { note: request.note }),
    })
    return { call, decision: request.decision }
  }

  async resolveSerialized(
    workId: string,
    request: WorkApprovalDecisionRequest | WorkAnswerRequest,
  ): Promise<ResolveDeferredCallResponse> {
    const db = this.#deps.call().db
    const action = 'resolve'
    const payloadHash = await sha256Hex(stableArgsJson(request))
    const existing = await getWorkOperation(db, workId, request.requestId)
    if (
      existing !== undefined &&
      (existing.action !== action || existing.payloadHash !== payloadHash)
    ) {
      throw new Error('work_conflict')
    }
    const clearOwnPending = (clearResuming = false) => {
      const raw = this.#deps.ctx.storage.kv.get<string>('work:pendingDecision')
      if (raw === undefined) return
      const parsed: unknown = JSON.parse(raw)
      if (
        typeof parsed === 'object' &&
        parsed !== null &&
        'requestId' in parsed &&
        parsed.requestId === request.requestId
      ) {
        this.#deps.ctx.storage.kv.delete('work:pendingDecision')
        if (clearResuming) this.#deps.ctx.storage.kv.delete('work:resuming')
      }
    }
    if (existing?.resultJson !== undefined && existing.resultJson !== '') {
      const parsed: unknown = JSON.parse(existing.resultJson)
      if (
        typeof parsed === 'object' &&
        parsed !== null &&
        'error' in parsed &&
        typeof parsed.error === 'string'
      ) {
        clearOwnPending()
        throw new Error(parsed.error)
      }
      if (
        typeof parsed === 'object' &&
        parsed !== null &&
        'approvalId' in parsed &&
        'state' in parsed &&
        typeof parsed.approvalId === 'string' &&
        (parsed.state === 'approved' || parsed.state === 'denied' || parsed.state === 'expired')
      ) {
        clearOwnPending()
        return { approvalId: parsed.approvalId, state: parsed.state }
      }
      throw new Error('work_conflict')
    }
    const pendingRaw = this.#deps.ctx.storage.kv.get<string>('work:pendingDecision')
    if (pendingRaw !== undefined) {
      const pending: unknown = JSON.parse(pendingRaw)
      if (
        typeof pending === 'object' &&
        pending !== null &&
        'requestId' in pending &&
        pending.requestId !== request.requestId
      ) {
        throw new Error('work_conflict')
      }
      if (
        typeof pending === 'object' &&
        pending !== null &&
        'request' in pending &&
        stableArgsJson(pending.request) !== stableArgsJson(request)
      ) {
        throw new Error('work_conflict')
      }
    }
    const pendingOps = await listPendingWorkOperations(db, workId)
    if (
      pendingOps.some(
        (operation) => operation.action === action && operation.requestId !== request.requestId,
      )
    ) {
      throw new Error('work_conflict')
    }
    const work = await this.#deps.memberWork(workId)
    const calls = await this.#deps.deferredCalls()
    const isAnswer = !('decision' in request)
    const existingCall = calls.find((item) => item.approvalId === request.approvalId)
    const finishError = async (message: string) => {
      if (existing !== undefined) {
        await finishWorkOperation(db, workId, request.requestId, JSON.stringify({ error: message }))
      }
      clearOwnPending(true)
    }
    const reconcileExpired = async () => {
      const current = await getWork(db, workId)
      if (
        current === undefined ||
        current.status === 'failed' ||
        current.status === 'completed' ||
        current.status === 'cancelled' ||
        current.status === 'paused'
      )
        return
      const remaining = (await this.#deps.deferredCalls()).filter(
        (call) => call.state === 'pending' && call.expiresAt > Date.now(),
      )
      if (remaining.length === 0) {
        await this.#deps.transition(current, 'failed', undefined, 'work_deferred_expired')
        return
      }
      const status =
        current.status === 'waiting_input' || current.status === 'waiting_approval'
          ? current.status
          : remaining.some((call) => call.prompt?.kind === 'question')
            ? 'waiting_input'
            : 'waiting_approval'
      if (current.status !== status) await this.#deps.transition(current, status)
      const expiry = remaining.reduce((min, call) => Math.min(min, call.expiresAt), Infinity)
      if (Number.isFinite(expiry)) {
        await setAlarmNoLaterThan(this.#deps.ctx.storage, 'recovery', expiry)
      }
    }
    const terminal = work.status === 'cancelled' || work.status === 'completed'
    const committed =
      existing !== undefined &&
      (existingCall?.state === 'approved' ||
        existingCall?.state === 'consumed' ||
        existingCall?.state === 'denied')
    if (terminal && !committed) {
      await finishError('work_terminal')
      throw new Error('work_terminal')
    }
    if (existingCall === undefined) {
      await finishError('approval_not_found')
      throw new Error('approval_not_found')
    }
    if (isAnswer !== (existingCall.prompt?.kind === 'question')) {
      const message =
        existingCall.prompt?.kind === 'question'
          ? 'work_question_required'
          : 'work_approval_required'
      await finishError(message)
      throw new Error(message)
    }
    if (existingCall.state !== 'pending' || existingCall.expiresAt <= Date.now()) {
      const state =
        existingCall.state === 'pending'
          ? 'expired'
          : existingCall.state === 'approved' || existingCall.state === 'consumed'
            ? 'approved'
            : existingCall.state === 'denied'
              ? 'denied'
              : 'expired'
      if (state === 'expired') {
        if (existing === undefined && pendingRaw === undefined) {
          throw new Error('approval_expired')
        }
        await finishError('approval_expired')
        await reconcileExpired()
        throw new Error('approval_expired')
      }
      if (existing === undefined) throw new Error('approval_not_pending')
      if (!isAnswer && (request.decision === 'approve') !== (state === 'approved')) {
        throw new Error('approval_not_pending')
      }
      const response: ResolveDeferredCallResponse = { approvalId: request.approvalId, state }
      if (existing !== undefined) {
        await finishWorkOperation(db, workId, request.requestId, JSON.stringify(response))
      }
      clearOwnPending()
      if (!terminal) {
        if (state === 'approved') this.#deps.ctx.storage.kv.put('work:resuming', true)
        await setAlarmNoLaterThan(this.#deps.ctx.storage, 'recovery', Date.now() + 500)
      }
      return response
    }
    const validated = this.#validateDeferredRequest(work, request, calls, true)
    const resumeRequestId = `approval:${request.approvalId}:${validated.decision}`
    this.#deps.ctx.storage.kv.put(
      'work:pendingDecision',
      JSON.stringify({ requestId: request.requestId, request }),
    )
    this.#deps.ctx.storage.kv.put('work:resuming', true)
    await setAlarmNoLaterThan(this.#deps.ctx.storage, 'recovery', Date.now() + 500)
    if (existing === undefined) {
      if (
        !(await reserveWorkOperation(db, {
          workId,
          requestId: request.requestId,
          action,
          payloadHash,
          resultJson: '',
        }))
      ) {
        const raced = await getWorkOperation(db, workId, request.requestId)
        if (raced !== undefined && (raced.action !== action || raced.payloadHash !== payloadHash)) {
          throw new Error('work_conflict')
        }
        return this.resolveSerialized(workId, request)
      }
    }
    this.#deps.ctx.storage.kv.put('work:lastRequestId', resumeRequestId)
    if (work.status !== 'running') {
      const running = await this.#deps.transition(work, 'running')
      if (running === undefined) throw new Error('work_conflict')
    }
    const input = isAnswer
      ? {
          approvalId: request.approvalId,
          decision: 'approve' as const,
          ...('selected' in request && request.selected !== undefined
            ? { selected: request.selected }
            : {}),
        }
      : {
          approvalId: request.approvalId,
          decision: 'decision' in request ? request.decision : 'approve',
          ...('decision' in request && request.note !== undefined ? { note: request.note } : {}),
        }
    let response: ResolveDeferredCallResponse
    try {
      response = await this.#deps.resolveDeferredCall(input)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const after = (await this.#deps.deferredCalls()).find(
        (item) => item.approvalId === request.approvalId,
      )
      if (after !== undefined && after.state !== 'pending') {
        await setAlarmNoLaterThan(this.#deps.ctx.storage, 'recovery', Date.now() + 500)
        throw error
      }
      await finishWorkOperation(db, workId, request.requestId, JSON.stringify({ error: message }))
      clearOwnPending()
      this.#deps.ctx.storage.kv.delete('work:resuming')
      if (message === 'approval_expired') {
        await reconcileExpired()
      } else {
        const current = await getWork(db, workId)
        if (current !== undefined && current.status === 'running' && after?.state === 'pending') {
          await this.#deps.transition(
            current,
            work.status === 'waiting_input' ? 'waiting_input' : 'waiting_approval',
          )
        } else if (
          current !== undefined &&
          current.status !== 'failed' &&
          current.status !== 'completed' &&
          current.status !== 'cancelled'
        ) {
          await this.#deps.transition(current, 'failed', undefined, 'work_deferred_expired')
        }
      }
      throw error
    }
    if (response.state === 'expired') {
      await finishWorkOperation(
        db,
        workId,
        request.requestId,
        JSON.stringify({ error: 'approval_expired' }),
      )
      clearOwnPending(true)
      this.#deps.ctx.storage.kv.delete('work:resuming')
      await reconcileExpired()
      throw new Error('approval_expired')
    }
    await finishWorkOperation(db, workId, request.requestId, JSON.stringify(response))
    clearOwnPending()
    await setAlarmNoLaterThan(this.#deps.ctx.storage, 'recovery', Date.now() + 500)
    return response
  }
}
