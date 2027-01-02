import type { AgentEnv } from '../../env.ts'
import { encodeWorkspaceEvent } from '../../events.ts'
import { WORKSPACE_DIRECTORY_OBJECT_NAME } from '../../protocol/object-names.ts'
import type {
  WorkspaceStreamEvent,
  WorkspaceFileView,
  WorkspaceFileListQuery,
  WorkspaceFileUploadRequest,
  WorkspaceFileDeleteRequest,
  WorkspaceDmImportRequest,
  WorkspaceFileDownload,
  WorkScheduleCreateRequest,
  WorkScheduleControlRequest,
  WorkScheduleView,
} from '../../protocol.ts'
import { managementDb } from '../registry/db.ts'
import { findWorkspaceById, projectWorkspaceDirectory } from '../registry/workspace.ts'
import { admitAgent } from '../registry/registry.ts'
import { listRegistryAgents } from '../registry/registry-db.ts'
import { errorText } from '../../shared/errors.ts'
import { MEMORY_AGENT_NAME, workspaceExtractionJobs } from '../memory/jobs.ts'
import { sourceExtractionCheckpoint } from '../memory/store/checkpoint.ts'
import { memoryDb } from '../memory/store/db.ts'
import { WorkspaceFileOperations } from './file-operations.ts'
import { WorkspaceWorkSchedules } from './work-schedules.ts'
import { WorkspaceWorkLinks } from './work-links.ts'
import { WorkspaceMemoryOperations } from './memory-operations.ts'
import { WorkspaceRouting } from './routing.ts'
import { WorkspaceTurnExecution } from './turn-execution.ts'
import { WorkspaceMessageSend } from './send-message.ts'
import { WorkspaceLifecycle } from './lifecycle.ts'
import { openLocalDb } from '../object-storage/db.ts'
import type { LocalDb } from '../object-storage/db.ts'
import {
  activeWorkspaceTurns,
  applyWorkspaceTurnDelta,
  clearWorkspaceProjectionPending,
  cancelOrphanOptionalTurns,
  failWorkspaceTurn,
  planningWorkspaceRoutes,
  selectingWorkspaceRoutes,
  recoverRunningWorkspaceTurns,
  resetWorkspaceTurnPartial,
  initializeWorkspace,
  markWorkspaceRead,
  retryWorkspaceTurnResult,
  retryableWorkspaceTurn,
  stopWorkspaceTurns,
  workspaceHistory as readWorkspaceHistory,
  workspaceMessageById,
  workspaceProjectionPendingRevision,
  workspaceRetryReplay,
  workspaceState,
  workspaceSnapshot,
  workspaceMessageAddresses,
  workspaceTurn,
  rewindWorkspaceExtraction,
  setWorkspaceExtractionEnqueued,
  workspaceExtractionState,
} from './storage/workspace.ts'
import {
  workspaceMessageViewOf,
  workspaceSummaryOf,
  workspaceTurnViewOf,
  workspaceViewOf,
} from './views.ts'
import type { WorkspaceAgentMap } from './views.ts'
import type {
  ChangeWorkspaceMembersInput,
  InitializeWorkspaceInput,
  MarkWorkspaceReadInput,
  RetryWorkspaceTurnInput,
  SendWorkspaceMessageInput,
  SetWorkspaceMemberParticipationInput,
  StopWorkspaceInput,
  UpdateWorkspaceInput,
  WorkspaceHistoryInput,
  WorkspaceHistoryState,
  WorkspaceExtractionContext,
  WorkspaceExtractionPage,
  WorkspaceEvidenceSource,
  WorkspaceWorkSource,
  WorkspaceWorkLink,
  WorkspaceWorkReportInput,
  WorkspaceWorkReportResult,
  WorkspaceLifecycleInput,
  WorkspaceSendState,
  WorkspaceState,
  WorkspaceStopState,
  WorkspaceTurnRecord,
} from './types.ts'

const PROJECTION_RETRY_MS = 5_000

interface WorkspaceSubscriber {
  detail: boolean
  controller: ReadableStreamDefaultController<Uint8Array>
}

export class WorkspaceObject {
  readonly ctx: DurableObjectState
  readonly env: AgentEnv
  readonly #local: Promise<LocalDb>
  readonly #subscribers = new Set<WorkspaceSubscriber>()
  #projection: Promise<void> = Promise.resolve()
  #extractionFlush: Promise<void> = Promise.resolve()
  readonly #files: WorkspaceFileOperations
  readonly #workSchedules: WorkspaceWorkSchedules
  readonly #workLinks: WorkspaceWorkLinks
  readonly #memoryOperations: WorkspaceMemoryOperations
  readonly #routing: WorkspaceRouting
  readonly #turnExecution: WorkspaceTurnExecution
  readonly #messageSend: WorkspaceMessageSend
  readonly #lifecycle: WorkspaceLifecycle
  /** The directory row could not be compared or repaired at startup, so the alarm projects again. */
  #directoryUnchecked = false

  constructor(ctx: DurableObjectState, env: AgentEnv) {
    this.ctx = ctx
    this.env = env
    this.#local = openLocalDb(ctx.storage)
    this.#files = new WorkspaceFileOperations({
      ctx,
      env,
      local: this.#local,
      scheduleRetry: (at) => this.#scheduleRetry(at),
      publishFilesEvent: (workspaceId, revision, sourceWorkIds) =>
        this.#publish(
          { type: 'files', workspaceId, revision, sourceWorkIds },
          { audience: 'detail' },
        ),
    })
    this.#workSchedules = new WorkspaceWorkSchedules({
      env,
      local: this.#local,
      scheduleRetry: (at) => this.#scheduleRetry(at),
      publishSchedule: (workspaceId, scheduleId) => this.#publishSchedule(workspaceId, scheduleId),
      resolveWorkInputs: (fileIds) => this.workspaceResolveWorkInputs(fileIds),
    })
    this.#workLinks = new WorkspaceWorkLinks({
      ctx,
      env,
      local: this.#local,
      publish: (event) => this.#publish(event, { audience: 'detail' }),
      project: (state) => this.#project(state),
    })
    this.#memoryOperations = new WorkspaceMemoryOperations({
      env,
      local: this.#local,
      beforeMutation: () => this.#beforeMutation(),
      agentMap: () => this.#agentMap(),
    })
    this.#routing = new WorkspaceRouting({
      ctx,
      env,
      local: this.#local,
      publishRoute: (workspaceId, messageId, active) =>
        this.#publishRoute(workspaceId, messageId, active),
      publishTurn: (workspaceId, turn) => this.#publishTurn(workspaceId, turn),
      project: (state) => this.#project(state),
    })
    this.#turnExecution = new WorkspaceTurnExecution({
      ctx,
      env,
      local: this.#local,
      publish: (event) => this.#publish(event, { audience: 'detail' }),
      publishTurn: (workspaceId, turn) => this.#publishTurn(workspaceId, turn),
      project: (state) => this.#project(state),
      abortMemberReply: (agentId, turnId) => this.#abortMemberReply(agentId, turnId),
      scheduleExtraction: (workspaceId) => this.#scheduleExtraction(workspaceId),
    })
    this.#messageSend = new WorkspaceMessageSend({
      ctx,
      env,
      local: this.#local,
      beforeMutation: () => this.#beforeMutation(),
      publish: (event) => this.#publish(event, { audience: 'detail' }),
      publishTurn: (workspaceId, turn) => this.#publishTurn(workspaceId, turn),
      publishRoute: (workspaceId, messageId, active) =>
        this.#publishRoute(workspaceId, messageId, active),
      abortMemberReply: (agentId, turnId) => this.#abortMemberReply(agentId, turnId),
      project: (state) => this.#project(state),
      runRoute: (messageId) => this.#runRoute(messageId),
      scheduleExtraction: (workspaceId) => this.#scheduleExtraction(workspaceId),
    })
    this.#lifecycle = new WorkspaceLifecycle({
      local: this.#local,
      beforeMutation: () => this.#beforeMutation(),
      publishRoute: (workspaceId, messageId, active) =>
        this.#publishRoute(workspaceId, messageId, active),
      publishTurn: (workspaceId, turn) => this.#publishTurn(workspaceId, turn),
      abortMemberReply: (agentId, turnId) => this.#abortMemberReply(agentId, turnId),
      suspendIneligibleWorkSchedules: (db, state) =>
        this.#workSchedules.suspendIneligible(db, state),
      project: (state) => this.#project(state),
      scheduleExtraction: (workspaceId) => this.#scheduleExtraction(workspaceId),
    })
    void ctx.blockConcurrencyWhile(async () => {
      const db = await this.#local
      const state = workspaceState(db)
      if (state === undefined) return
      const recovered = recoverRunningWorkspaceTurns(db, Date.now())
      for (const turn of recovered) await this.#abortMemberReply(turn.agentId, turn.turnId)
      const cancelledOptional = cancelOrphanOptionalTurns(db, Date.now())
      const pending = activeWorkspaceTurns(db).some((turn) => turn.state === 'pending')
      const selecting =
        selectingWorkspaceRoutes(db).length > 0 || planningWorkspaceRoutes(db).length > 0
      try {
        const row = await findWorkspaceById(managementDb(this.env.MANAGEMENT_DB), state.workspaceId)
        const staleProjection =
          row !== undefined &&
          (row.lastMessageSeq !== state.lastMessageSeq ||
            row.readPosition !== state.readPosition ||
            row.activeTurnCount !== state.activeTurnCount ||
            row.projectionRevision < state.revision)
        if (
          recovered.length > 0 ||
          cancelledOptional.length > 0 ||
          workspaceProjectionPendingRevision(db) > 0 ||
          staleProjection
        ) {
          await this.#project(workspaceSnapshot(db))
        }
      } catch {
        this.#directoryUnchecked = true
        await this.#scheduleRetry(Date.now() + PROJECTION_RETRY_MS)
      }
      await this.#scheduleExtraction(state.workspaceId)
      if (pending || selecting) await this.ctx.storage.setAlarm(Date.now())
    })
  }

  async #agentMap(): Promise<WorkspaceAgentMap> {
    const rows = await listRegistryAgents(this.env.MANAGEMENT_DB, {})
    return new Map(
      rows.map((row) => [
        row.agentId,
        { displayName: row.displayName, avatar: row.avatar, status: row.status },
      ]),
    )
  }

  #publish(event: WorkspaceStreamEvent, options: { audience: 'detail' | 'summary' }): void {
    const encoded = new TextEncoder().encode(encodeWorkspaceEvent(event))
    for (const subscriber of this.#subscribers) {
      if (subscriber.detail !== (options.audience === 'detail')) continue
      try {
        subscriber.controller.enqueue(encoded)
      } catch {
        this.#subscribers.delete(subscriber)
      }
    }
  }

  #publishTurn(workspaceId: string, turn: WorkspaceTurnRecord): void {
    this.#publish(
      { type: 'turn', workspaceId, turn: workspaceTurnViewOf(turn) },
      { audience: 'detail' },
    )
  }

  #publishSchedule(workspaceId: string, scheduleId: string): void {
    this.#publish({ type: 'schedule', workspaceId, scheduleId }, { audience: 'detail' })
  }

  #publishRoute(workspaceId: string, messageId: string, active: boolean): void {
    this.#publish({ type: 'route', workspaceId, messageId, active }, { audience: 'detail' })
  }

  async #scheduleExtraction(workspaceId: string): Promise<void> {
    const db = await this.#local
    const state = workspaceExtractionState(db, workspaceId)
    if (state.pendingThrough <= state.enqueuedThrough) return
    const at = Math.max(state.flushAfter, Date.now())
    const scheduled = await this.ctx.storage.getAlarm()
    if (scheduled === null || scheduled > at) await this.ctx.storage.setAlarm(at)
  }

  #serializeExtraction(operation: () => Promise<void>): Promise<void> {
    this.#extractionFlush = this.#extractionFlush.catch(() => undefined).then(operation)
    return this.#extractionFlush
  }

  resumeWorkspaceExtraction(agentId: string): Promise<void> {
    return this.#serializeExtraction(async () => {
      const db = await this.#local
      const state = workspaceState(db)
      if (state?.status !== 'active' || !state.memberIds.includes(agentId)) return
      rewindWorkspaceExtraction(db, state.workspaceId)
      await this.#scheduleExtraction(state.workspaceId)
    })
  }

  async #flushExtractionNow(workspaceId: string): Promise<void> {
    const db = await this.#local
    const state = workspaceExtractionState(db, workspaceId)
    if (state.pendingThrough <= state.enqueuedThrough) return
    if (Date.now() < state.flushAfter) {
      await this.#scheduleExtraction(workspaceId)
      return
    }
    try {
      // Nothing could be saved, so the entries stay unread until a member allows extraction.
      if (!(await this.workspaceExtractionContext()).extracts) return
      const checkpoint = await sourceExtractionCheckpoint(
        memoryDb(this.env.MEMORY_DB),
        'workspace',
        workspaceId,
      )
      // Start from what was extracted, not from what was enqueued: a job may fail or stop early.
      for (const job of workspaceExtractionJobs(workspaceId, checkpoint, state.pendingThrough)) {
        await this.env.AGENTS.getByName(MEMORY_AGENT_NAME).enqueue(job)
      }
      setWorkspaceExtractionEnqueued(db, workspaceId, state.pendingThrough)
    } catch (error) {
      console.warn('Workspace extraction enqueue deferred', workspaceId, errorText(error))
      const retryAt = Date.now() + PROJECTION_RETRY_MS
      const scheduled = await this.ctx.storage.getAlarm()
      if (scheduled === null || scheduled > retryAt) await this.ctx.storage.setAlarm(retryAt)
    }
  }

  async #abortMemberReply(agentId: string, turnId: string): Promise<void> {
    try {
      await this.env.AGENTS.getByName(agentId).cancelWorkspaceReply(turnId)
    } catch {
      return
    }
  }

  async #runTurn(turnId: string): Promise<void> {
    return this.#turnExecution.run(turnId)
  }

  async #runRoute(messageId: string): Promise<void> {
    return this.#routing.run(messageId)
  }

  async #recoverPlanningRoute(messageId: string): Promise<void> {
    return this.#routing.recoverPlanning(messageId)
  }

  async #project(state: WorkspaceState): Promise<void> {
    const run = this.#projection.then(
      () => this.#projectNow(state),
      () => this.#projectNow(state),
    )
    this.#projection = run.catch(() => {})
    return run
  }

  async #projectNow(state: WorkspaceState): Promise<void> {
    try {
      await projectWorkspaceDirectory(this.env.MANAGEMENT_DB, state)
      const agents = await this.#agentMap()
      const latest = workspaceSnapshot(await this.#local)
      if (latest.revision > state.revision) return
      const summary = workspaceSummaryOf(state, agents)
      this.#publish(
        { type: 'summary', workspaceId: state.workspaceId, workspace: summary },
        { audience: 'summary' },
      )
      this.#publish(
        {
          type: 'summary',
          workspaceId: state.workspaceId,
          workspace: workspaceViewOf(state, agents),
        },
        { audience: 'detail' },
      )
      await this.env.AGENTS.getByName(WORKSPACE_DIRECTORY_OBJECT_NAME).publishWorkspaceSummary(
        summary,
      )
      clearWorkspaceProjectionPending(await this.#local, state.revision)
      this.#directoryUnchecked = false
    } catch (error) {
      await this.#scheduleRetry(Date.now() + PROJECTION_RETRY_MS)
      throw error
    }
  }

  async #scheduleRetry(at: number): Promise<void> {
    const scheduled = await this.ctx.storage.getAlarm()
    if (scheduled === null || scheduled > at) await this.ctx.storage.setAlarm(at)
  }

  async #beforeMutation(): Promise<void> {
    await this.#scheduleRetry(Date.now() + PROJECTION_RETRY_MS)
  }

  async alarm(): Promise<void> {
    const db = await this.#local
    const initial = workspaceState(db)
    if (initial === undefined) return
    const extraction = workspaceExtractionState(db, initial.workspaceId)
    if (extraction.pendingThrough > extraction.enqueuedThrough) {
      if (Date.now() >= extraction.flushAfter) {
        await this.#serializeExtraction(() => this.#flushExtractionNow(initial.workspaceId))
      } else await this.#scheduleExtraction(initial.workspaceId)
    }
    let projectionFailed = false
    if (this.#directoryUnchecked || workspaceProjectionPendingRevision(db) > 0) {
      try {
        await this.#project(workspaceSnapshot(db))
      } catch {
        projectionFailed = true
      }
    }
    const state = workspaceSnapshot(db)
    if (state.status === 'active') {
      for (const messageId of selectingWorkspaceRoutes(db)) {
        this.ctx.waitUntil(this.#runRoute(messageId))
      }
      for (const messageId of planningWorkspaceRoutes(db)) {
        this.ctx.waitUntil(this.#recoverPlanningRoute(messageId))
      }
      let failedRunning = false
      for (const turn of activeWorkspaceTurns(db)) {
        if (turn.state === 'running' && !this.#turnExecution.isRunning(turn.turnId)) {
          const failed = failWorkspaceTurn(
            db,
            turn.turnId,
            'workspace_turn_interrupted',
            Date.now(),
          )
          if (failed !== undefined) {
            failedRunning = true
            this.#publishTurn(state.workspaceId, failed)
          }
        }
      }
      const cancelledOptional = cancelOrphanOptionalTurns(db, Date.now())
      for (const turn of cancelledOptional) {
        this.#publishTurn(state.workspaceId, turn)
        await this.#abortMemberReply(turn.agentId, turn.turnId)
      }
      if (failedRunning || cancelledOptional.length > 0) {
        try {
          await this.#project(workspaceSnapshot(db))
        } catch {
          projectionFailed = true
        }
      }
      const active = activeWorkspaceTurns(db)
      if (!active.some((turn) => turn.state === 'running')) {
        const next = active.find((turn) => turn.state === 'pending')
        if (next !== undefined) this.ctx.waitUntil(this.#runTurn(next.turnId))
      }
    }
    await this.#files.cleanupFiles(db)
    await this.#workSchedules.run(db)
    if (projectionFailed) await this.#scheduleRetry(Date.now() + PROJECTION_RETRY_MS)
  }

  async workspaceCreateWorkSchedule(request: WorkScheduleCreateRequest): Promise<WorkScheduleView> {
    return this.#workSchedules.create(request)
  }

  async workspaceWorkSchedules(): Promise<WorkScheduleView[]> {
    return this.#workSchedules.list()
  }

  async workspaceControlWorkSchedule(
    scheduleId: string,
    request: WorkScheduleControlRequest,
  ): Promise<WorkScheduleView> {
    return this.#workSchedules.control(scheduleId, request)
  }

  async initializeWorkspace(input: InitializeWorkspaceInput): Promise<WorkspaceState> {
    await this.#beforeMutation()
    const state = initializeWorkspace(await this.#local, input)
    await this.#project(state)
    return state
  }

  async workspaceState(): Promise<WorkspaceState> {
    await this.#beforeMutation()
    const state = workspaceSnapshot(await this.#local)
    await this.#project(state)
    return state
  }

  async workspaceDiscoveryState(): Promise<WorkspaceState> {
    return workspaceSnapshot(await this.#local)
  }

  async workspaceReadEntries(request: {
    after: number
    limit: number
    throughEntry?: number
  }): Promise<WorkspaceExtractionPage> {
    return this.#memoryOperations.readEntries(request)
  }

  async workspaceExtractionContext(): Promise<WorkspaceExtractionContext> {
    return this.#memoryOperations.extractionContext()
  }

  async workspaceEvidenceMeta(request: {
    from: number
    to: number
  }): Promise<WorkspaceEvidenceSource | undefined> {
    return this.#memoryOperations.evidenceMeta(request)
  }

  async workspaceMemorySourceQuote(request: {
    scope: string
    from: number
    to: number
    messageId?: string
  }): Promise<
    { quote: string; conversationName: string; seq: number; messageId: string } | undefined
  > {
    return this.#memoryOperations.sourceQuote(request)
  }

  async workspaceCurationAllowed(request: {
    scope: string
    from: number
    to: number
  }): Promise<boolean> {
    return this.#memoryOperations.curationAllowed(request)
  }

  async workspaceMemoryChangedFor(scopes: string[]): Promise<void> {
    return this.#memoryOperations.memoryChangedFor(scopes)
  }

  async updateWorkspace(input: UpdateWorkspaceInput): Promise<WorkspaceState> {
    return this.#lifecycle.update(input)
  }

  async workspaceMembersReplay(input: ChangeWorkspaceMembersInput): Promise<WorkspaceState | null> {
    return this.#lifecycle.membersReplay(input)
  }

  async changeWorkspaceMembers(input: ChangeWorkspaceMembersInput): Promise<WorkspaceState> {
    return this.#lifecycle.changeMembers(input)
  }

  async setWorkspaceMemberParticipation(
    input: SetWorkspaceMemberParticipationInput,
  ): Promise<WorkspaceState> {
    return this.#lifecycle.setMemberParticipation(input)
  }

  async archiveWorkspace(input: WorkspaceLifecycleInput): Promise<WorkspaceState> {
    return this.#lifecycle.archive(input)
  }

  async restoreWorkspace(input: WorkspaceLifecycleInput): Promise<WorkspaceState> {
    return this.#lifecycle.restore(input)
  }

  async workspaceSend(request: SendWorkspaceMessageInput): Promise<WorkspaceSendState> {
    return this.#messageSend.send(request)
  }

  async workspaceStop(input: StopWorkspaceInput): Promise<WorkspaceStopState> {
    await this.#beforeMutation()
    const db = await this.#local
    const stopped = stopWorkspaceTurns(db, input, Date.now())
    const workspaceId = workspaceSnapshot(db).workspaceId
    for (const turn of stopped.turns) {
      this.#publishTurn(workspaceId, turn)
      await this.#abortMemberReply(turn.agentId, turn.turnId)
    }
    for (const messageId of stopped.cancelledRouteMessageIds ?? []) {
      this.#publishRoute(workspaceId, messageId, false)
    }
    if (stopped.turns.length > 0 || (stopped.cancelledRouteMessageIds?.length ?? 0) > 0) {
      await this.#project(workspaceSnapshot(db))
    }
    return stopped
  }

  async workspaceRetry(input: RetryWorkspaceTurnInput): Promise<WorkspaceTurnRecord> {
    await this.#beforeMutation()
    const db = await this.#local
    const replayed = workspaceRetryReplay(db, input)
    if (replayed !== undefined) return replayed
    const { turn } = retryableWorkspaceTurn(db, input.turnId)
    await admitAgent(this.env.MANAGEMENT_DB, turn.agentId, 'chat')
    const { turn: created, created: isNew } = retryWorkspaceTurnResult(db, input, Date.now())
    if (!isNew) return created
    const state = workspaceSnapshot(db)
    this.#publishTurn(state.workspaceId, created)
    await this.#project(state)
    await this.ctx.storage.setAlarm(Date.now())
    return created
  }

  async workspaceFiles(query: WorkspaceFileListQuery = {}): Promise<WorkspaceFileView[]> {
    return this.#files.workspaceFiles(query)
  }

  async workspaceUploadFile(request: WorkspaceFileUploadRequest): Promise<WorkspaceFileView> {
    return this.#files.workspaceUploadFile(request)
  }

  async workspaceFile(fileId: string): Promise<WorkspaceFileView> {
    return this.#files.workspaceFile(fileId)
  }

  async workspaceDownloadFile(fileId: string): Promise<WorkspaceFileDownload> {
    return this.#files.workspaceDownloadFile(fileId)
  }

  async workspaceDeleteFile(request: WorkspaceFileDeleteRequest): Promise<void> {
    return this.#files.workspaceDeleteFile(request)
  }

  async workspaceImportDmArtifact(request: WorkspaceDmImportRequest): Promise<WorkspaceFileView> {
    return this.#files.workspaceImportDmArtifact(request)
  }

  async workspaceSaveWorkArtifact(input: {
    workId: string
    sourceMessageId: string
    authorAgentId: string
    memberGeneration: number
    artifactId: string
    filename: string
    mediaType: string
    bytes: Uint8Array
  }): Promise<WorkspaceFileView> {
    return this.#files.workspaceSaveWorkArtifact(input)
  }

  async workspaceWorkFiles(workId: string): Promise<WorkspaceFileView[]> {
    return this.#files.workspaceWorkFiles(workId)
  }

  async workspaceResolveWorkInputs(fileIds: readonly string[]): Promise<WorkspaceFileView[]> {
    return this.#files.workspaceResolveWorkInputs(fileIds)
  }

  async workspaceWorkReportReceipt(input: {
    workId: string
    receipt: string
    payloadHash: string
  }) {
    return this.#workLinks.reportReceipt(input)
  }

  async workspacePublishWorkReport(
    input: WorkspaceWorkReportInput,
  ): Promise<WorkspaceWorkReportResult> {
    return this.#workLinks.publishReport(input)
  }

  async workspaceLinkWork(link: WorkspaceWorkLink): Promise<void> {
    return this.#workLinks.link(link)
  }

  async workspaceInvalidateWork(workId: string): Promise<void> {
    return this.#workLinks.invalidate(workId)
  }

  async workspaceWorks(): Promise<WorkspaceWorkLink[]> {
    return this.#workLinks.list()
  }

  async workspaceWorkSource(request: {
    messageId: string
  }): Promise<WorkspaceWorkSource | undefined> {
    return this.#workLinks.source(request)
  }

  async workspaceHistory(input: WorkspaceHistoryInput): Promise<WorkspaceHistoryState> {
    return readWorkspaceHistory(await this.#local, input)
  }

  async workspaceMarkRead(input: MarkWorkspaceReadInput): Promise<number> {
    await this.#beforeMutation()
    const db = await this.#local
    const before = workspaceSnapshot(db)
    const lastReadSeq = markWorkspaceRead(db, input, Date.now())
    if (lastReadSeq !== before.readPosition) {
      this.#publish(
        { type: 'read', workspaceId: before.workspaceId, readPosition: lastReadSeq },
        { audience: 'detail' },
      )
      await this.#project(workspaceSnapshot(db))
    }
    return lastReadSeq
  }

  async workspaceTurnActive(turnId: string): Promise<boolean> {
    const db = await this.#local
    const state = workspaceSnapshot(db)
    if (state.status !== 'active') return false
    const turn = workspaceTurn(db, turnId)
    return (
      turn !== undefined &&
      turn.state === 'running' &&
      state.memberIds.includes(turn.agentId) &&
      state.memberGenerations[turn.agentId] === turn.memberGeneration
    )
  }

  async workspaceTurnEligible(turnId: string, agentId: string): Promise<boolean> {
    const db = await this.#local
    const state = workspaceSnapshot(db)
    const turn = workspaceTurn(db, turnId)
    if (
      state.status !== 'active' ||
      turn === undefined ||
      turn.state !== 'running' ||
      turn.agentId !== agentId ||
      !state.memberIds.includes(agentId) ||
      state.memberGenerations[agentId] !== turn.memberGeneration
    ) {
      return false
    }
    const trigger = workspaceMessageById(db, turn.messageId)
    if (trigger === undefined) return false
    return (
      state.participations[agentId] !== 'mentioned' ||
      workspaceMessageAddresses(db, trigger, agentId)
    )
  }

  async workspaceTurnDelta(
    turnId: string,
    input: { delta: string; offset: number; text: string },
  ): Promise<void> {
    const db = await this.#local
    const turn = workspaceTurn(db, turnId)
    if (turn?.optional === true) return
    const applied = applyWorkspaceTurnDelta(db, turnId, input.delta, input.offset, input.text)
    if (applied === undefined || applied.delta.length === 0) return
    const state = workspaceSnapshot(db)
    this.#publish(
      { type: 'turn_delta', workspaceId: state.workspaceId, turnId, delta: applied.delta },
      { audience: 'detail' },
    )
  }

  async workspaceTurnReset(turnId: string): Promise<void> {
    const db = await this.#local
    const turn = workspaceTurn(db, turnId)
    if (turn?.optional === true) return
    if (!resetWorkspaceTurnPartial(db, turnId)) return
    const state = workspaceSnapshot(db)
    this.#publish(
      { type: 'turn_reset', workspaceId: state.workspaceId, turnId },
      { audience: 'detail' },
    )
  }

  async workspaceSubscribe(input: { detail?: boolean } = {}): Promise<ReadableStream<Uint8Array>> {
    const detail = input.detail === true
    const agents = await this.#agentMap()
    const db = await this.#local
    const state = workspaceSnapshot(db)
    const history = detail ? readWorkspaceHistory(db, { limit: 50 }) : undefined
    const snapshotMessages = history === undefined ? [] : [...history.messages]
    const snapshotTurns = history === undefined ? [] : [...history.turns]
    if (history !== undefined) {
      const activeTurns = activeWorkspaceTurns(db)
      const turnIds = new Set(snapshotTurns.map((turn) => turn.turnId))
      const messageIds = new Set(snapshotMessages.map((message) => message.messageId))
      for (const turn of activeTurns) {
        if (!turnIds.has(turn.turnId)) snapshotTurns.push(turn)
        if (!messageIds.has(turn.messageId)) {
          const message = workspaceMessageById(db, turn.messageId)
          if (message !== undefined) {
            snapshotMessages.push(message)
            messageIds.add(message.messageId)
          }
        }
      }
      snapshotMessages.sort((left, right) => left.seq - right.seq)
    }
    const initial: WorkspaceStreamEvent =
      detail && history !== undefined
        ? {
            type: 'snapshot',
            workspaceId: state.workspaceId,
            workspace: workspaceViewOf(state, agents),
            messages: snapshotMessages.map(workspaceMessageViewOf),
            turns: snapshotTurns.map(workspaceTurnViewOf),
            routingMessageIds: history.routingMessageIds,
            readPosition: history.readPosition,
          }
        : {
            type: 'summary',
            workspaceId: state.workspaceId,
            workspace: workspaceSummaryOf(state, agents),
          }
    const encoded = new TextEncoder().encode(encodeWorkspaceEvent(initial))
    let subscriber: WorkspaceSubscriber | undefined
    return new ReadableStream<Uint8Array>({
      start: (controller) => {
        subscriber = { detail, controller }
        this.#subscribers.add(subscriber)
        try {
          controller.enqueue(encoded)
        } catch {
          this.#subscribers.delete(subscriber)
        }
      },
      cancel: () => {
        if (subscriber !== undefined) this.#subscribers.delete(subscriber)
      },
    })
  }
}
