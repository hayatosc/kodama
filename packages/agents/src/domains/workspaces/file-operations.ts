import { MAX_ARTIFACT_BYTES } from '../../protocol/artifacts.ts'
import type { AgentEnv } from '../../env.ts'
import type {
  WorkspaceFileDeleteRequest,
  WorkspaceFileDownload,
  WorkspaceFileListQuery,
  WorkspaceFileUploadRequest,
  WorkspaceFileView,
  WorkspaceDmImportRequest,
} from '../../protocol.ts'
import { sha256Hex } from '../../shared/hash.ts'
import { stableArgsJson } from '../../shared/stable-args-json.ts'
import { uuidv7 } from '../../shared/uuid.ts'
import type { LocalDb } from '../object-storage/db.ts'
import { managementDb } from '../registry/db.ts'
import { findAgentById } from '../registry/registry-db.ts'
import { getWork } from '../registry/work-db.ts'
import {
  cleanupWorkspaceFiles,
  scheduleWorkspaceFileCleanup,
  storeWorkspaceFile,
  workspaceFilePayloadHash,
  workspaceFilePrefix,
} from './files.ts'
import type { WorkspaceFileRecord } from './storage/files.ts'
import {
  deleteWorkspaceFile,
  getWorkspaceFile,
  getWorkspaceFileByRequest,
  listWorkspaceFiles,
  listWorkspaceFilesByWork,
  setWorkspaceFileState,
} from './storage/files.ts'
import { workspaceState } from './storage/workspace.ts'
import type { WorkspaceState } from './types.ts'

function workspaceFileView(row: WorkspaceFileRecord): WorkspaceFileView {
  return {
    fileId: row.fileId,
    workspaceId: row.workspaceId,
    ...(row.authorAgentId === null ? {} : { authorAgentId: row.authorAgentId }),
    ...(row.sourceWorkId === null ? {} : { sourceWorkId: row.sourceWorkId }),
    ...(row.sourceMessageId === null ? {} : { sourceMessageId: row.sourceMessageId }),
    sourceKind: row.sourceKind,
    filename: row.filename,
    mediaType: row.mediaType,
    size: row.size,
    state: row.state,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
  }
}

interface WorkspaceFileOperationsDeps {
  ctx: DurableObjectState
  env: AgentEnv
  local: Promise<LocalDb>
  scheduleRetry: (at: number) => Promise<void>
  publishFilesEvent: (workspaceId: string, revision: number, sourceWorkIds: string[]) => void
}

export class WorkspaceFileOperations {
  readonly #deps: WorkspaceFileOperationsDeps
  readonly #fileRequestLocks = new Map<string, Promise<void>>()

  constructor(deps: WorkspaceFileOperationsDeps) {
    this.#deps = deps
  }

  #filePrefix(workspaceId: string): string {
    return workspaceFilePrefix(workspaceId)
  }

  #fileDeps(db: LocalDb, state: WorkspaceState) {
    return {
      env: this.#deps.env,
      db,
      state,
      scheduleRetry: (at: number) => this.#deps.scheduleRetry(at),
      scheduleCleanup: (target: LocalDb) => this.#scheduleFileCleanup(target),
      publishFiles: (workspaceId: string, sourceWorkIds: string[]) =>
        this.#publishFiles(workspaceId, sourceWorkIds),
    }
  }

  #publishFiles(workspaceId: string, sourceWorkIds: string[]): void {
    const revision = (this.#deps.ctx.storage.kv.get<number>('workspace:filesRevision') ?? 0) + 1
    this.#deps.ctx.storage.kv.put('workspace:filesRevision', revision)
    this.#deps.publishFilesEvent(workspaceId, revision, sourceWorkIds)
  }

  async #activeFilesState() {
    const db = await this.#deps.local
    const state = workspaceState(db)
    if (state === undefined || state.status !== 'active') throw new Error('workspace_unavailable')
    return { db, state }
  }

  async workspaceFiles(query: WorkspaceFileListQuery = {}): Promise<WorkspaceFileView[]> {
    const { db, state } = await this.#activeFilesState()
    const before =
      query.before === undefined
        ? undefined
        : (() => {
            const cursor = getWorkspaceFile(db, state.workspaceId, query.before)
            return cursor === undefined
              ? undefined
              : { createdAt: cursor.createdAt, fileId: cursor.fileId }
          })()
    if (query.before !== undefined && before === undefined) return []
    return listWorkspaceFiles(db, state.workspaceId, Date.now(), query.limit ?? 50, before).map(
      workspaceFileView,
    )
  }

  async workspaceUploadFile(request: WorkspaceFileUploadRequest): Promise<WorkspaceFileView> {
    return this.#withFileRequestLock('operator', request.requestId, () => this.#uploadFile(request))
  }

  async #uploadFile(request: WorkspaceFileUploadRequest): Promise<WorkspaceFileView> {
    const { db, state } = await this.#activeFilesState()
    if (request.bytes.byteLength > MAX_ARTIFACT_BYTES) throw new Error('workspace_file_too_large')
    const payloadHash = await workspaceFilePayloadHash(
      request.filename,
      request.mediaType,
      request.bytes,
    )
    const existing = getWorkspaceFileByRequest(db, state.workspaceId, 'operator', request.requestId)
    if (existing !== undefined) {
      if (existing.payloadHash !== payloadHash) throw new Error('workspace_file_conflict')
      if (existing.state !== 'ready' || existing.expiresAt <= Date.now()) {
        throw new Error('workspace_file_unavailable')
      }
      return workspaceFileView(existing)
    }
    const record = await storeWorkspaceFile(this.#fileDeps(db, state), {
      fileId: uuidv7(),
      requestId: request.requestId,
      sourceKind: 'operator',
      payloadHash,
      filename: request.filename,
      mediaType: request.mediaType,
      bytes: request.bytes,
    })
    return workspaceFileView(record)
  }

  async workspaceFile(fileId: string): Promise<WorkspaceFileView> {
    const { db, state } = await this.#activeFilesState()
    const row = getWorkspaceFile(db, state.workspaceId, fileId)
    if (row === undefined || row.state !== 'ready' || row.expiresAt <= Date.now()) {
      throw new Error('workspace_file_unavailable')
    }
    return workspaceFileView(row)
  }

  async workspaceDownloadFile(fileId: string): Promise<WorkspaceFileDownload> {
    const { db, state } = await this.#activeFilesState()
    const row = getWorkspaceFile(db, state.workspaceId, fileId)
    if (
      row === undefined ||
      row.state !== 'ready' ||
      row.expiresAt <= Date.now() ||
      !row.storageKey.startsWith(this.#filePrefix(state.workspaceId)) ||
      row.size > MAX_ARTIFACT_BYTES
    ) {
      throw new Error('workspace_file_unavailable')
    }
    const object = await this.#deps.env.ARCHIVE.get(row.storageKey)
    if (object === null || object.size !== row.size) throw new Error('workspace_file_unavailable')
    const bytes = new Uint8Array(await object.arrayBuffer())
    if (bytes.byteLength !== row.size) throw new Error('workspace_file_unavailable')
    const finalState = workspaceState(db)
    const finalRow = getWorkspaceFile(db, state.workspaceId, fileId)
    if (
      finalState === undefined ||
      finalState.status !== 'active' ||
      finalRow === undefined ||
      finalRow.state !== 'ready' ||
      finalRow.expiresAt <= Date.now() ||
      finalRow.size !== row.size
    ) {
      throw new Error('workspace_file_unavailable')
    }
    return { file: workspaceFileView(finalRow), bytes }
  }

  async workspaceDeleteFile(request: WorkspaceFileDeleteRequest): Promise<void> {
    const { db, state } = await this.#activeFilesState()
    const row = getWorkspaceFile(db, state.workspaceId, request.fileId)
    if (row === undefined || row.state === 'deleted') return
    if (!row.storageKey.startsWith(this.#filePrefix(state.workspaceId))) {
      throw new Error('workspace_file_unavailable')
    }
    setWorkspaceFileState(db, state.workspaceId, row.fileId, 'deleting', Date.now())
    await this.#deps.scheduleRetry(Date.now())
    await this.#deps.env.ARCHIVE.delete(row.storageKey)
    deleteWorkspaceFile(db, state.workspaceId, row.fileId, Date.now())
    this.#publishFiles(state.workspaceId, row.sourceWorkId === null ? [] : [row.sourceWorkId])
    await this.#scheduleFileCleanup(db)
  }

  async #withFileRequestLock<T>(
    sourceKind: 'operator' | 'dm_import',
    requestId: string,
    run: () => Promise<T>,
  ): Promise<T> {
    const key = `${sourceKind}:${requestId}`
    const previous = this.#fileRequestLocks.get(key) ?? Promise.resolve()
    const runPromise = previous.then(run)
    const tail = runPromise.then(
      () => undefined,
      () => undefined,
    )
    this.#fileRequestLocks.set(key, tail)
    void tail.finally(() => {
      if (this.#fileRequestLocks.get(key) === tail) this.#fileRequestLocks.delete(key)
    })
    return runPromise
  }

  async workspaceImportDmArtifact(request: WorkspaceDmImportRequest): Promise<WorkspaceFileView> {
    return this.#withFileRequestLock('dm_import', request.requestId, () =>
      this.#importDmArtifact(request),
    )
  }

  async #importDmArtifact(request: WorkspaceDmImportRequest): Promise<WorkspaceFileView> {
    const { db, state } = await this.#activeFilesState()
    if (!state.memberIds.includes(request.agentId)) throw new Error('workspace_file_unauthorized')
    const agent = await findAgentById(managementDb(this.#deps.env.MANAGEMENT_DB), request.agentId)
    if (
      agent === undefined ||
      agent.kind !== 'working' ||
      agent.status !== 'active' ||
      agent.currentVersion !== agent.appliedVersion
    ) {
      throw new Error('workspace_file_unauthorized')
    }
    const payloadHash = await sha256Hex(
      stableArgsJson({ agentId: request.agentId, artifactId: request.artifactId }),
    )
    const existing = getWorkspaceFileByRequest(
      db,
      state.workspaceId,
      'dm_import',
      request.requestId,
    )
    if (existing !== undefined) {
      if (existing.payloadHash !== payloadHash) throw new Error('workspace_file_conflict')
      if (existing.state !== 'ready' || existing.expiresAt <= Date.now()) {
        throw new Error('workspace_file_unavailable')
      }
      return workspaceFileView(existing)
    }
    const artifact = await this.#deps.env.AGENTS.getByName(agent.objectName).downloadArtifact(
      request.artifactId,
    )
    if (artifact.bytes.byteLength > MAX_ARTIFACT_BYTES) throw new Error('workspace_file_too_large')
    const record = await storeWorkspaceFile(this.#fileDeps(db, state), {
      fileId: uuidv7(),
      requestId: request.requestId,
      sourceKind: 'dm_import',
      payloadHash,
      authorAgentId: request.agentId,
      filename: artifact.filename,
      mediaType: artifact.mediaType,
      bytes: artifact.bytes,
    })
    return workspaceFileView(record)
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
    const { db, state } = await this.#activeFilesState()
    if (input.bytes.byteLength > MAX_ARTIFACT_BYTES) throw new Error('workspace_file_too_large')
    if (
      !state.memberIds.includes(input.authorAgentId) ||
      (state.memberGenerations[input.authorAgentId] ?? 1) !== input.memberGeneration
    ) {
      throw new Error('workspace_file_unauthorized')
    }
    const agent = await findAgentById(
      managementDb(this.#deps.env.MANAGEMENT_DB),
      input.authorAgentId,
    )
    const work = await getWork(managementDb(this.#deps.env.MANAGEMENT_DB), input.workId)
    if (
      work === undefined ||
      work.workspaceId !== state.workspaceId ||
      work.assigneeAgentId !== input.authorAgentId ||
      work.sourceMessageId !== input.sourceMessageId ||
      work.memberGeneration !== input.memberGeneration ||
      work.status === 'cancelled' ||
      work.status === 'completed' ||
      work.status === 'failed'
    ) {
      throw new Error('workspace_file_unauthorized')
    }
    if (
      agent === undefined ||
      agent.kind !== 'working' ||
      agent.status !== 'active' ||
      agent.currentVersion !== agent.appliedVersion
    ) {
      throw new Error('workspace_file_unauthorized')
    }
    const requestId = `work:${input.workId}:${input.artifactId}`
    const payloadHash = await sha256Hex(
      stableArgsJson({
        workId: input.workId,
        artifactId: input.artifactId,
        filename: input.filename,
        mediaType: input.mediaType,
        size: input.bytes.byteLength,
        digest: await sha256Hex(input.bytes),
      }),
    )
    const existing = getWorkspaceFileByRequest(db, state.workspaceId, 'work', requestId)
    if (existing !== undefined) {
      if (existing.payloadHash !== payloadHash) throw new Error('workspace_file_conflict')
      if (existing.state !== 'ready' || existing.expiresAt <= Date.now()) {
        throw new Error('workspace_file_unavailable')
      }
      return workspaceFileView(existing)
    }
    const record = await storeWorkspaceFile(this.#fileDeps(db, state), {
      fileId: uuidv7(),
      requestId,
      sourceKind: 'work',
      payloadHash,
      authorAgentId: input.authorAgentId,
      sourceWorkId: input.workId,
      sourceMessageId: input.sourceMessageId,
      filename: input.filename,
      mediaType: input.mediaType,
      bytes: input.bytes,
    })
    return workspaceFileView(record)
  }

  async workspaceWorkFiles(workId: string): Promise<WorkspaceFileView[]> {
    const { db, state } = await this.#activeFilesState()
    return listWorkspaceFilesByWork(db, state.workspaceId, workId, Date.now()).map(
      workspaceFileView,
    )
  }

  async workspaceResolveWorkInputs(fileIds: readonly string[]): Promise<WorkspaceFileView[]> {
    const { db, state } = await this.#activeFilesState()
    const now = Date.now()
    const views: WorkspaceFileView[] = []
    for (const fileId of new Set(fileIds)) {
      const row = getWorkspaceFile(db, state.workspaceId, fileId)
      if (
        row === undefined ||
        row.state !== 'ready' ||
        row.expiresAt <= now ||
        row.size > MAX_ARTIFACT_BYTES ||
        !row.storageKey.startsWith(this.#filePrefix(state.workspaceId))
      ) {
        throw new Error('workspace_file_unavailable')
      }
      views.push(workspaceFileView(row))
    }
    return views
  }

  async cleanupFiles(db: LocalDb): Promise<void> {
    const state = workspaceState(db)
    if (state === undefined) return
    const failed = await cleanupWorkspaceFiles(this.#fileDeps(db, state))
    if (failed) await this.#deps.scheduleRetry(Date.now() + 1000)
  }

  async #scheduleFileCleanup(db: LocalDb): Promise<void> {
    await scheduleWorkspaceFileCleanup(db, (at) => this.#deps.scheduleRetry(at))
  }
}
