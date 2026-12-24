import { Agent } from '../agent.ts'
import { managementDb } from '../../control-plane/db.ts'
import { createAgentModels } from '../../control-plane/models.ts'
import { currentConfig } from '../../control-plane/workflows/agents.service.ts'
import type { ManagementCall } from '../../control-plane/workflows/agents.service.ts'
import { readWork } from '../../control-plane/workflows/work.service.ts'
import type { WorkRecord } from '../../control-plane/work.repository.ts'
import {
  finishWorkOperation,
  getWork,
  getWorkOperation,
  reserveWorkOperation,
  updateWorkStatus,
  updateWorkStatusGuarded,
} from '../../control-plane/work.repository.ts'
import { isIdle } from '../runtime/harness.ts'
import type {
  WorkAnswerRequest,
  WorkApprovalDecisionRequest,
  WorkControlRequest,
  WorkFollowUpRequest,
  WorkStatus,
} from '../../protocol.ts'
import { findAgentById } from '../../control-plane/registry.repository.ts'
import { WORK_ALLOWED_TOOLS } from '../../lib/work-tools.ts'
import { workspaceObjectName } from '../../lib/workspace-object-name.ts'
import { workObjectAgentId, workObjectWorkId } from '../../lib/work-object-name.ts'
import { appliedSettings, appliedVersion } from '../runtime/config-apply.ts'
import { stableArgsJson } from '../../lib/stable-args-json.ts'
import type { Context } from '@earendil-works/pi-ai'
import type { ResolveDeferredCallResponse, WorkView } from '../../protocol.ts'
import { toolRefusal } from '../runtime/restrictions.ts'
import { workingExtensionTools } from '../runtime/tool-permissions.ts'

export class WorkObject extends Agent {
  #workspaceId: string | undefined
  #startSerial: Promise<void> = Promise.resolve()
  #operationSerial: Promise<void> = Promise.resolve()

  #call(): ManagementCall {
    return {
      env: this.env,
      db: managementDb(this.env.MANAGEMENT_DB),
      models: createAgentModels(),
      source: 'operator',
      now: Date.now(),
    }
  }

  protected override chatArchiveNamespace(): string {
    const name = this.ctx.id.name
    const workId = name === undefined ? undefined : workObjectWorkId(name)
    return workId === undefined ? this.#workAgentId() : `${this.#workAgentId()}/work/${workId}`
  }

  protected override chatArchiveWorkId(): string | undefined {
    const name = this.ctx.id.name
    return name === undefined ? undefined : workObjectWorkId(name)
  }

  #workAgentId(): string {
    const name = this.ctx.id.name
    if (name === undefined) throw new Error('Work objects are addressed by name')
    return workObjectAgentId(name)
  }

  protected override archivedEntry(): Promise<undefined> {
    return Promise.resolve(undefined)
  }

  protected override async prepare(): Promise<void> {}

  protected override archivesPrunedEntries(): boolean {
    return false
  }

  protected override workToolAllowlist(): ReadonlySet<string> {
    return WORK_ALLOWED_TOOLS
  }

  protected override archiveAllowed(): boolean {
    return this.ctx.storage.kv.get<boolean>('work:archiveFenced') !== true
  }

  async fenceWork(): Promise<void> {
    const name = this.ctx.id.name
    if (name !== undefined) {
      const work = await getWork(this.#call().db, workObjectWorkId(name))
      if (
        work !== undefined &&
        work.status !== 'completed' &&
        work.status !== 'failed' &&
        work.status !== 'cancelled'
      ) {
        await this.#transition(work, 'cancelled')
      }
    }
    this.ctx.storage.kv.put('work:archiveFenced', true)
    await this.ctx.storage.deleteAlarm()
    await this.settleArchive()
    await this.cancel()
  }

  async purgeWorkStorage(): Promise<void> {
    this.ctx.storage.kv.put('work:archiveFenced', true)
    await this.ctx.storage.deleteAlarm()
    await this.settleArchive()
    await this.ctx.storage.deleteAll()
    this.ctx.storage.kv.put('work:archiveFenced', true)
    await this.ctx.storage.deleteAlarm()
  }

  protected override allowRegistryCatchUp(): boolean {
    return false
  }

  protected override allowMcp(): boolean {
    return false
  }

  protected override workingMemoryWorkspaceId(): string | undefined {
    return this.#workspaceId ?? this.ctx.storage.kv.get<string>('work:workspaceId')
  }

  protected override async reportAppliedConfig(): Promise<void> {}

  async #assertAuthority(): Promise<void> {
    const name = this.ctx.id.name
    if (name === undefined) throw new Error('Work objects are addressed by name')
    const workId = workObjectWorkId(name)
    const agentId = workObjectAgentId(name)
    const call = this.#call()
    const work = await getWork(call.db, workId)
    if (work === undefined || work.assigneeAgentId !== agentId || work.status !== 'running') {
      throw new Error('work_unauthorized')
    }
    const agent = await findAgentById(call.db, agentId)
    if (
      agent === undefined ||
      agent.kind !== 'working' ||
      agent.status !== 'active' ||
      agent.currentVersion !== agent.appliedVersion ||
      (await appliedVersion(this.ctx.storage)) !== agent.appliedVersion
    ) {
      throw new Error('work_unauthorized')
    }
    const source = await this.env.AGENTS.getByName(
      workspaceObjectName(work.workspaceId),
    ).workspaceWorkSource({ messageId: work.sourceMessageId })
    if (
      source === undefined ||
      source.status !== 'active' ||
      !source.memberIds.includes(agentId) ||
      (source.memberGenerations[agentId] ?? 1) !== work.memberGeneration ||
      source.message.actorKind !== 'operator' ||
      source.message.content !== work.sourceContent
    ) {
      throw new Error('work_unauthorized')
    }
  }

  protected override async onToolBlocked(): Promise<void> {
    await this.#failWork('work_tool_forbidden')
  }

  protected override async beforeModelCall(context: Context): Promise<void> {
    try {
      await this.invalidateCredentials()
      await this.#assertAuthority()
    } catch (error) {
      await this.#failWork('work_unauthorized')
      throw error
    }
    const allowed = await this.#effectiveAllowedTools()
    if (context.tools !== undefined) {
      context.tools = context.tools.filter((tool) => allowed.has(tool.name))
    }
    for (let index = 0; index < context.messages.length; index++) {
      const message = context.messages[index]
      if (message?.role !== 'system' || !Array.isArray(message.toolsAdded)) continue
      context.messages[index] = {
        ...message,
        toolsAdded: message.toolsAdded.filter((tool) => allowed.has(tool.name)),
      }
    }
  }

  async #effectiveAllowedTools(): Promise<ReadonlySet<string>> {
    const name = this.ctx.id.name
    if (name !== undefined) {
      const work = await getWork(this.#call().db, workObjectWorkId(name))
      if (work?.allowedTools !== undefined) return new Set(work.allowedTools)
    }
    const stored = this.ctx.storage.kv.get<string>('work:allowedTools')
    if (stored === undefined) return WORK_ALLOWED_TOOLS
    const parsed: unknown = JSON.parse(stored)
    return new Set(
      Array.isArray(parsed)
        ? parsed.filter((item): item is string => typeof item === 'string')
        : [],
    )
  }

  async #failWork(reason: string): Promise<void> {
    const name = this.ctx.id.name
    if (name === undefined) return
    const workId = workObjectWorkId(name)
    const db = this.#call().db
    const work = await getWork(db, workId)
    if (work === undefined || work.status !== 'running') return
    const ok = await updateWorkStatusGuarded(
      db,
      workId,
      work.revision,
      'failed',
      Date.now(),
      undefined,
      reason,
    )
    if (ok) {
      const current = await getWork(db, workId)
      if (current !== undefined) await this.#link(current)
    }
  }

  protected override async beforeToolCall(toolName: string): Promise<void> {
    try {
      await this.#assertAuthority()
      if (!WORK_ALLOWED_TOOLS.has(toolName)) throw new Error('work_tool_forbidden')
      const name = this.ctx.id.name
      if (name === undefined) throw new Error('work_tool_forbidden')
      const work = await getWork(this.#call().db, workObjectWorkId(name))
      if (work === undefined) throw new Error('work_tool_forbidden')
      if (work.allowedTools !== undefined && !work.allowedTools.includes(toolName)) {
        throw new Error('work_tool_forbidden')
      }
      const applied = await appliedSettings(this.ctx.storage)
      if (toolRefusal(applied, toolName, 'working') !== undefined) {
        throw new Error('work_tool_forbidden')
      }
    } catch (error) {
      await this.#failWork(error instanceof Error ? error.message : String(error))
      throw error
    }
  }

  async #link(work: WorkView): Promise<void> {
    await this.env.AGENTS.getByName(workspaceObjectName(work.workspaceId)).workspaceLinkWork({
      workId: work.workId,
      workspaceId: work.workspaceId,
      assigneeAgentId: work.assigneeAgentId,
      title: work.title,
      status: work.status,
      revision: work.revision,
      updatedAt: Date.now(),
    })
  }

  async #transition(
    work: WorkView,
    status: WorkStatus,
    submissionId?: number,
    error?: string,
  ): Promise<WorkView | undefined> {
    const ok = await updateWorkStatusGuarded(
      this.#call().db,
      work.workId,
      work.revision,
      status,
      Date.now(),
      submissionId,
      error,
    )
    if (!ok) return undefined
    const current = await getWork(this.#call().db, work.workId)
    if (current === undefined) return undefined
    await this.#link(current)
    return current
  }

  async #memberWork(workId: string): Promise<WorkRecord> {
    const name = this.ctx.id.name
    if (name === undefined) throw new Error('Work objects are addressed by name')
    const agentId = workObjectAgentId(name)
    if (workObjectWorkId(name) !== workId) throw new Error('work_object_mismatch')
    const work = await getWork(this.#call().db, workId)
    if (work === undefined || work.assigneeAgentId !== agentId) throw new Error('Unknown work')
    const agent = await findAgentById(this.#call().db, agentId)
    const source = await this.env.AGENTS.getByName(
      workspaceObjectName(work.workspaceId),
    ).workspaceWorkSource({ messageId: work.sourceMessageId })
    if (
      agent === undefined ||
      agent.kind !== 'working' ||
      agent.status !== 'active' ||
      source === undefined ||
      source.status !== 'active' ||
      !source.memberIds.includes(agentId) ||
      (source.memberGenerations[agentId] ?? 1) !== work.memberGeneration
    ) {
      throw new Error('work_unauthorized')
    }
    return work
  }

  async #operate(
    workId: string,
    requestId: string,
    action: string,
    payload: unknown,
    stableRequestId: string | undefined,
    run: () => Promise<WorkView>,
  ): Promise<WorkView> {
    const queued = this.#operationSerial.then(() =>
      this.#operateSerialized(workId, requestId, action, payload, stableRequestId, run),
    )
    this.#operationSerial = queued.then(
      () => undefined,
      () => undefined,
    )
    return queued
  }

  async #operateSerialized(
    workId: string,
    requestId: string,
    action: string,
    payload: unknown,
    stableRequestId: string | undefined,
    run: () => Promise<WorkView>,
  ): Promise<WorkView> {
    const db = this.#call().db
    const payloadHash = stableArgsJson(payload)
    const existing = await getWorkOperation(db, workId, requestId)
    if (
      existing !== undefined &&
      (existing.action !== action || existing.payloadHash !== payloadHash)
    ) {
      throw new Error('work_conflict')
    }
    const before = await getWork(db, workId)
    if (before === undefined) throw new TypeError(`Unknown work: ${workId}`)
    if (existing?.resultJson !== undefined && existing.resultJson !== '') return before
    if (existing !== undefined) {
      const already =
        (action === 'pause' && before.status === 'paused') ||
        (action === 'stop' && before.status === 'cancelled') ||
        (stableRequestId !== undefined && (await this.submission(stableRequestId)) !== undefined)
      if (already) {
        await finishWorkOperation(
          db,
          workId,
          requestId,
          JSON.stringify({
            workId: before.workId,
            status: before.status,
            revision: before.revision,
          }),
        )
        return before
      }
    } else if (
      !(await reserveWorkOperation(db, {
        workId,
        requestId,
        action,
        payloadHash,
        resultJson: '',
      }))
    ) {
      const raced = await getWorkOperation(db, workId, requestId)
      if (raced !== undefined && (raced.action !== action || raced.payloadHash !== payloadHash)) {
        throw new Error('work_conflict')
      }
      const current = await getWork(db, workId)
      if (current === undefined) throw new TypeError(`Unknown work: ${workId}`)
      return current
    }
    const result = await run()
    await finishWorkOperation(
      db,
      workId,
      requestId,
      JSON.stringify({ workId: result.workId, status: result.status, revision: result.revision }),
    )
    return result
  }

  async followUpWork(workId: string, request: WorkFollowUpRequest): Promise<WorkView> {
    const work = await this.#memberWork(workId)
    return this.#operate(
      work.workId,
      request.requestId,
      'followup',
      request,
      request.requestId,
      () => this.#followUpWorkInner(workId, request),
    )
  }

  async pauseWork(workId: string, request: WorkControlRequest): Promise<WorkView> {
    const work = await this.#memberWork(workId)
    return this.#operate(work.workId, request.requestId, 'pause', request, undefined, () =>
      this.#pauseWorkInner(workId, request),
    )
  }

  async resumeWork(workId: string, request: WorkControlRequest): Promise<WorkView> {
    const work = await this.#memberWork(workId)
    return this.#operate(
      work.workId,
      request.requestId,
      'resume',
      request,
      `resume-${request.requestId}`,
      () => this.#resumeWorkInner(workId, request),
    )
  }

  async stopWork(workId: string, request: WorkControlRequest): Promise<WorkView> {
    const work = await this.#memberWork(workId)
    return this.#operate(work.workId, request.requestId, 'stop', request, undefined, () =>
      this.#stopWorkInner(workId, request),
    )
  }

  async retryWork(workId: string, request: WorkControlRequest): Promise<WorkView> {
    const work = await this.#memberWork(workId)
    return this.#operate(
      work.workId,
      request.requestId,
      'retry',
      request,
      `retry-${request.requestId}`,
      () => this.#retryWorkInner(workId, request),
    )
  }

  async #followUpWorkInner(workId: string, request: WorkFollowUpRequest): Promise<WorkView> {
    const work = await this.#memberWork(workId)
    if (work.status === 'paused') throw new Error('work_paused')
    if (work.status === 'waiting_approval') throw new Error('work_waiting_approval')
    if (work.status !== 'running' && work.status !== 'waiting_input') {
      throw new Error('work_not_running')
    }
    const next = await this.#transition(work, 'running')
    if (next === undefined) throw new Error('work_conflict')
    this.ctx.storage.kv.put('work:lastRequestId', request.requestId)
    await this.submitWorkMessage(request.requestId, request.content, request.mode, {
      workId: work.workId,
      workspaceId: work.workspaceId,
      operation: request.mode,
    })
    return (await getWork(this.#call().db, workId)) ?? next
  }

  async #pauseWorkInner(workId: string, _request: WorkControlRequest): Promise<WorkView> {
    const work = await this.#memberWork(workId)
    if (work.status === 'paused') return work
    if (work.status === 'completed' || work.status === 'failed' || work.status === 'cancelled') {
      throw new Error('work_terminal')
    }
    this.ctx.storage.kv.put('work:pausedFrom', work.status)
    const paused = await this.#transition(work, 'paused')
    if (paused === undefined) throw new Error('work_conflict')
    await this.cancel()
    return paused
  }

  async #resumeWorkInner(workId: string, request: WorkControlRequest): Promise<WorkView> {
    const work = await this.#memberWork(workId)
    if (work.status === 'running') return work
    if (work.status !== 'paused') throw new Error('work_not_paused')
    const pausedFrom = this.ctx.storage.kv.get<WorkStatus>('work:pausedFrom')
    const pending = (await this.deferredCalls()).filter((call) => call.state === 'pending')
    const target: WorkStatus =
      pausedFrom === 'waiting_approval' && pending.some((call) => call.prompt?.kind !== 'question')
        ? 'waiting_approval'
        : pausedFrom === 'waiting_input' && pending.some((call) => call.prompt?.kind === 'question')
          ? 'waiting_input'
          : 'running'
    const next = await this.#transition(work, target)
    if (next === undefined) throw new Error('work_conflict')
    if (target !== 'running') return next
    const requestId = `resume-${request.requestId}`
    this.ctx.storage.kv.put('work:lastRequestId', requestId)
    await this.submitWorkMessage(
      requestId,
      '[Resume the paused work. Continue from the persisted conversation; do not repeat completed side effects.]',
      'followUp',
      { workId: work.workId, workspaceId: work.workspaceId, operation: 'resume' },
    )
    return (await getWork(this.#call().db, workId)) ?? next
  }

  async #stopWorkInner(workId: string, _request: WorkControlRequest): Promise<WorkView> {
    const work = await this.#memberWork(workId)
    if (work.status === 'cancelled') return work
    if (work.status === 'completed' || work.status === 'failed') throw new Error('work_terminal')
    const cancelled = await this.#transition(work, 'cancelled')
    if (cancelled === undefined) {
      const current = await getWork(this.#call().db, workId)
      if (current?.status === 'cancelled') return current
      throw new Error('work_conflict')
    }
    await this.cancel()
    return cancelled
  }

  async #retryWorkInner(workId: string, request: WorkControlRequest): Promise<WorkView> {
    const work = await this.#memberWork(workId)
    if (work.status !== 'failed') throw new Error('work_not_failed')
    const next = await this.#transition(work, 'running')
    if (next === undefined) throw new Error('work_conflict')
    const requestId = `retry-${request.requestId}`
    this.ctx.storage.kv.put('work:lastRequestId', requestId)
    await this.submitWorkMessage(
      requestId,
      '[Retry the failed work. Continue from the persisted conversation; do not repeat completed side effects.]',
      'followUp',
      { workId: work.workId, workspaceId: work.workspaceId, operation: 'retry' },
    )
    return (await getWork(this.#call().db, workId)) ?? next
  }

  async workDeferredCalls(workId: string) {
    await this.#memberWork(workId)
    return this.deferredCalls()
  }

  async resolveWorkDeferredCall(
    workId: string,
    request: WorkApprovalDecisionRequest | WorkAnswerRequest,
  ): Promise<ResolveDeferredCallResponse> {
    const work = await this.#memberWork(workId)
    if (work.status !== 'waiting_approval' && work.status !== 'waiting_input') {
      throw new Error('work_not_waiting')
    }
    const calls = await this.deferredCalls()
    const call = calls.find((item) => item.approvalId === request.approvalId)
    if (call === undefined) throw new Error('approval_not_found')
    const isAnswer = !('decision' in request)
    if (isAnswer && call.prompt?.kind !== 'question') throw new Error('work_approval_required')
    if (!isAnswer && call.prompt?.kind === 'question') throw new Error('work_question_required')
    const running = await this.#transition(work, 'running')
    if (running === undefined) throw new Error('work_conflict')
    const input =
      'decision' in request
        ? {
            approvalId: request.approvalId,
            decision: request.decision,
            ...(request.note === undefined ? {} : { note: request.note }),
          }
        : {
            approvalId: request.approvalId,
            decision: 'approve' as const,
            ...(request.selected === undefined ? {} : { selected: request.selected }),
          }
    return this.resolveDeferredCall(input)
  }

  protected override async onIdle(): Promise<void> {
    const name = this.ctx.id.name
    if (name === undefined) return
    const workId = workObjectWorkId(name)
    const work = await getWork(this.#call().db, workId)
    if (work === undefined) return
    await this.#link(work)
    if (work.status !== 'running') return
    const pending = (await this.deferredCalls()).filter((call) => call.state === 'pending')
    if (pending.length > 0) {
      const status = pending.some((call) => call.prompt?.kind === 'question')
        ? 'waiting_input'
        : 'waiting_approval'
      await this.#transition(work, status)
      return
    }
    if (!(await isIdle(await this.harness()))) return
    const requestId = this.ctx.storage.kv.get<string>('work:lastRequestId')
    if (requestId !== undefined) {
      const submission = await this.submission(requestId)
      if (submission?.status === 'unanswered') {
        await this.#transition(work, 'failed', undefined, submission.reason)
        return
      }
      if (submission !== undefined && submission.status !== 'done') return
    }
    await this.#transition(work, 'completed')
  }

  async readWork(workspaceId: string, workId: string): Promise<WorkView> {
    const name = this.ctx.id.name
    if (name === undefined) throw new Error('Work objects are addressed by name')
    if (workObjectWorkId(name) !== workId) throw new Error('work_object_mismatch')
    return readWork(this.#call(), workspaceId, workId)
  }

  async startWork(workId: string): Promise<WorkView> {
    const run = this.#startSerial.then(() => this.#startWork(workId))
    this.#startSerial = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  async #startWork(workId: string): Promise<WorkView> {
    await this.invalidateCredentials()
    const db = managementDb(this.env.MANAGEMENT_DB)
    const name = this.ctx.id.name
    if (name === undefined) throw new Error('Work objects are addressed by name')
    const agentId = workObjectAgentId(name)
    if (workObjectWorkId(name) !== workId) throw new Error('work_object_mismatch')
    let work = await getWork(db, workId)
    if (work === undefined) throw new TypeError(`Unknown work: ${workId}`)
    if (work.assigneeAgentId !== agentId) throw new Error('work_assignee_mismatch')
    if (work.status === 'completed') return work
    if (work.status === 'running' && work.submissionId !== undefined) return work
    if (work.status !== 'queued' && work.status !== 'running') throw new Error('work_not_startable')
    const source = await this.env.AGENTS.getByName(
      workspaceObjectName(work.workspaceId),
    ).workspaceWorkSource({ messageId: work.sourceMessageId })
    if (
      source === undefined ||
      source.status !== 'active' ||
      !source.memberIds.includes(work.assigneeAgentId) ||
      (source.memberGenerations[work.assigneeAgentId] ?? 1) !== work.memberGeneration ||
      source.message.actorKind !== 'operator' ||
      source.message.content !== work.sourceContent
    ) {
      await updateWorkStatus(
        db,
        workId,
        work.revision,
        'failed',
        Date.now(),
        undefined,
        'work_unauthorized',
      )
      const failed = await getWork(db, workId)
      if (failed === undefined) throw new TypeError(`Unknown work: ${workId}`)
      return failed
    }
    this.#workspaceId = work.workspaceId
    this.ctx.storage.kv.put('work:workspaceId', work.workspaceId)
    const call = this.#call()
    const { row, config } = await currentConfig(call, agentId)
    if (row.status !== 'active' || row.currentVersion !== row.appliedVersion) {
      await updateWorkStatus(
        db,
        workId,
        work.revision,
        'failed',
        Date.now(),
        undefined,
        'work_agent_unavailable',
      )
      const failed = await getWork(db, workId)
      if (failed === undefined) throw new TypeError(`Unknown work: ${workId}`)
      return failed
    }
    const allowedTools =
      work.allowedTools === undefined ? WORK_ALLOWED_TOOLS : new Set(work.allowedTools)
    this.ctx.storage.kv.put('work:allowedTools', JSON.stringify([...allowedTools]))
    const tools = config.settings.tools.filter((tool) => allowedTools.has(tool))
    const toolPolicy = Object.fromEntries(
      Object.entries(config.settings.toolPolicy ?? {}).filter(
        ([tool]) => allowedTools.has(tool) || workingExtensionTools.has(tool),
      ),
    )
    for (const tool of workingExtensionTools) {
      if (!allowedTools.has(tool)) toolPolicy[tool] = 'deny'
    }
    const targetSettings = { ...config.settings, tools, toolPolicy, mcp: [] }
    const applied = await this.applyConfig({
      agentId,
      version: config.version,
      settings: targetSettings,
    })
    const staleMatches =
      applied.state === 'stale' &&
      JSON.stringify(await appliedSettings(this.ctx.storage)) === JSON.stringify(targetSettings)
    if (applied.state !== 'applied' && !staleMatches) {
      await updateWorkStatus(
        db,
        workId,
        work.revision,
        'failed',
        Date.now(),
        undefined,
        'work_config_unavailable',
      )
      const failed = await getWork(db, workId)
      if (failed === undefined) throw new TypeError(`Unknown work: ${workId}`)
      return failed
    }
    const saveMemory = await this.prepareMemory(targetSettings)
    saveMemory?.()
    const started = await updateWorkStatusGuarded(db, workId, work.revision, 'running', Date.now())
    if (started) {
      const linked = await getWork(db, workId)
      if (linked !== undefined) await this.#link(linked)
    }
    if (!started) {
      const current = await getWork(db, workId)
      if (current === undefined) throw new TypeError(`Unknown work: ${workId}`)
      if (current.status === 'running' && current.submissionId !== undefined) return current
      if (current.status === 'completed' || current.status === 'failed') return current
      if (current.status !== 'running') throw new Error('work_conflict')
      work = current
    }
    try {
      const content = [
        `Work: ${work.title}`,
        `Source message (operator request):\n${work.sourceContent}`,
        `Context (selected by operator):\n${work.context}`,
      ].join('\n\n')
      this.ctx.storage.kv.put('work:lastRequestId', `work-${work.workId}`)
      const submission = await this.submitWorkInput(`work-${work.workId}`, content, {
        workId: work.workId,
        workspaceId: work.workspaceId,
        sourceMessageId: work.sourceMessageId,
        assigneeAgentId: work.assigneeAgentId,
      })
      const current = await getWork(db, workId)
      if (current === undefined) throw new TypeError(`Unknown work: ${workId}`)
      if (current.submissionId === submission.id) return current
      const saved = await updateWorkStatusGuarded(
        db,
        workId,
        current.revision,
        current.status,
        Date.now(),
        submission.id,
      )
      const latest = await getWork(db, workId)
      if (latest === undefined) throw new TypeError(`Unknown work: ${workId}`)
      if (latest.submissionId !== undefined) return latest
      if (!saved) throw new Error('work_conflict')
    } catch (error) {
      const current = await getWork(db, workId)
      if (
        current !== undefined &&
        current.status === 'running' &&
        current.submissionId === undefined
      ) {
        await updateWorkStatus(
          db,
          workId,
          current.revision,
          'failed',
          Date.now(),
          undefined,
          error instanceof Error ? error.message : String(error),
        )
      }
      throw error
    }
    const final = await getWork(db, workId)
    if (final === undefined) throw new TypeError(`Unknown work: ${workId}`)
    await this.#link(final)
    return final
  }
}
