import { EXTENSION_RETENTION_MS } from '../../contracts.ts'
import type { AgentEnv } from '../../env.ts'
import { managementDb } from '../../control-plane/db.ts'
import { findAgentById } from '../../control-plane/registry.repository.ts'
import { getWork } from '../../control-plane/work.repository.ts'
import { sha256Hex } from '../../lib/hash.ts'
import { stableArgsJson } from '../../lib/stable-args-json.ts'
import type { LocalDb } from '../local-db/local.ts'
import type { WorkspaceState } from './types.ts'
import { workspaceState } from '../local-db/workspace.repository.ts'
import {
  claimWorkspaceFileState,
  getWorkspaceFile,
  insertWorkspaceFile,
  listWorkspaceFileCleanup,
  markWorkspaceFileReady,
  purgeWorkspaceFile,
  setWorkspaceFileState,
  workspaceFileCleanupBounds,
} from '../local-db/workspace-files.repository.ts'
import type { WorkspaceFileRecord } from '../local-db/workspace-files.repository.ts'

export const WORKSPACE_FILE_UPLOAD_GRACE_MS = 60_000

export function workspaceFilePrefix(workspaceId: string): string {
  return `workspace-files/${encodeURIComponent(workspaceId)}/`
}

export async function workspaceFilePayloadHash(
  filename: string,
  mediaType: string,
  bytes: Uint8Array,
): Promise<string> {
  return sha256Hex(
    stableArgsJson({ filename, mediaType, size: bytes.byteLength, digest: await sha256Hex(bytes) }),
  )
}

export interface StoreWorkspaceFileDeps {
  env: AgentEnv
  db: LocalDb
  state: WorkspaceState
  scheduleRetry: (at: number) => Promise<void>
  scheduleCleanup: (db: LocalDb) => Promise<void>
  publishFiles: (workspaceId: string, sourceWorkIds: string[]) => void
}

export interface StoreWorkspaceFileInput {
  fileId: string
  requestId: string
  sourceKind: 'operator' | 'dm_import' | 'work'
  payloadHash: string
  authorAgentId?: string
  sourceWorkId?: string
  sourceMessageId?: string
  filename: string
  mediaType: string
  bytes: Uint8Array
}

async function assertWorkCanStore(
  env: AgentEnv,
  state: WorkspaceState,
  input: StoreWorkspaceFileInput,
): Promise<void> {
  if (input.sourceKind !== 'work' || input.sourceWorkId === undefined) return
  const work = await getWork(managementDb(env.MANAGEMENT_DB), input.sourceWorkId)
  if (
    work === undefined ||
    work.workspaceId !== state.workspaceId ||
    work.assigneeAgentId !== input.authorAgentId ||
    input.authorAgentId === undefined ||
    work.sourceMessageId !== input.sourceMessageId ||
    work.memberGeneration !== (state.memberGenerations[input.authorAgentId] ?? 1) ||
    !['running', 'waiting_input', 'waiting_approval'].includes(work.status)
  ) {
    throw new Error('workspace_file_unauthorized')
  }
}

export async function storeWorkspaceFile(
  deps: StoreWorkspaceFileDeps,
  input: StoreWorkspaceFileInput,
): Promise<WorkspaceFileRecord> {
  const { db, env, state } = deps
  await assertWorkCanStore(env, state, input)
  const now = Date.now()
  const storageKey = `${workspaceFilePrefix(state.workspaceId)}${input.fileId}`
  const record: WorkspaceFileRecord = {
    fileId: input.fileId,
    workspaceId: state.workspaceId,
    requestId: input.requestId,
    sourceKind: input.sourceKind,
    payloadHash: input.payloadHash,
    authorAgentId: input.authorAgentId ?? null,
    sourceWorkId: input.sourceWorkId ?? null,
    sourceMessageId: input.sourceMessageId ?? null,
    filename: input.filename,
    mediaType: input.mediaType,
    size: input.bytes.byteLength,
    storageKey,
    state: 'uploading',
    everReady: false,
    createdAt: now,
    updatedAt: now,
    expiresAt: now + EXTENSION_RETENTION_MS,
  }
  insertWorkspaceFile(db, record)
  await deps.scheduleRetry(now)
  try {
    await env.ARCHIVE.put(storageKey, input.bytes, {
      httpMetadata: { contentType: 'application/octet-stream' },
    })
    const current = workspaceState(db)
    if (current === undefined || current.status !== 'active') {
      throw new Error('workspace_unavailable')
    }
    if (input.authorAgentId !== undefined) {
      const memberStillActive = current.memberIds.includes(input.authorAgentId)
      const generationMatches =
        (current.memberGenerations[input.authorAgentId] ?? 1) ===
        (state.memberGenerations[input.authorAgentId] ?? 1)
      const agent = await findAgentById(managementDb(env.MANAGEMENT_DB), input.authorAgentId)
      if (
        !memberStillActive ||
        !generationMatches ||
        agent === undefined ||
        agent.kind !== 'working' ||
        agent.status !== 'active' ||
        agent.currentVersion !== agent.appliedVersion
      ) {
        throw new Error('workspace_file_unauthorized')
      }
      await assertWorkCanStore(env, state, input)
      const finalState = workspaceState(db)
      if (
        finalState === undefined ||
        finalState.status !== 'active' ||
        !finalState.memberIds.includes(input.authorAgentId) ||
        (finalState.memberGenerations[input.authorAgentId] ?? 1) !==
          (state.memberGenerations[input.authorAgentId] ?? 1)
      ) {
        throw new Error('workspace_file_unauthorized')
      }
    }
    if (!markWorkspaceFileReady(db, state.workspaceId, record.fileId, Date.now())) {
      throw new Error('workspace_file_unavailable')
    }
  } catch (error) {
    try {
      await env.ARCHIVE.delete(storageKey)
      purgeWorkspaceFile(db, state.workspaceId, record.fileId)
    } catch {
      setWorkspaceFileState(db, state.workspaceId, record.fileId, 'deleting', Date.now())
      await deps.scheduleCleanup(db).catch(async () => {
        await deps.scheduleRetry(Date.now() + 1000)
      })
    }
    throw error
  }
  const ready = getWorkspaceFile(db, state.workspaceId, record.fileId)
  if (ready === undefined || ready.state !== 'ready') throw new Error('workspace_file_unavailable')
  deps.publishFiles(
    state.workspaceId,
    input.sourceKind === 'work' && input.sourceWorkId !== undefined ? [input.sourceWorkId] : [],
  )
  await deps.scheduleCleanup(db)
  return ready
}

export async function cleanupWorkspaceFiles(deps: StoreWorkspaceFileDeps): Promise<boolean> {
  const now = Date.now()
  const rows = listWorkspaceFileCleanup(deps.db, now, now - WORKSPACE_FILE_UPLOAD_GRACE_MS)
  const changed = new Map<string, Set<string>>()
  let failed = false
  for (const row of rows) {
    try {
      let state = row.state
      if (state === 'uploading' || state === 'ready') {
        if (
          !claimWorkspaceFileState(deps.db, row.workspaceId, row.fileId, state, 'deleting', now)
        ) {
          continue
        }
        state = 'deleting'
      }
      if (row.storageKey.startsWith(workspaceFilePrefix(row.workspaceId))) {
        await deps.env.ARCHIVE.delete(row.storageKey)
      }
      if (state === 'deleted' || !row.everReady) {
        purgeWorkspaceFile(deps.db, row.workspaceId, row.fileId)
      } else {
        setWorkspaceFileState(deps.db, row.workspaceId, row.fileId, 'deleted', Date.now())
      }
      const affected = changed.get(row.workspaceId) ?? new Set<string>()
      if (row.sourceWorkId !== null) affected.add(row.sourceWorkId)
      changed.set(row.workspaceId, affected)
    } catch {
      failed = true
    }
  }
  for (const [workspaceId, sourceWorkIds] of changed) {
    deps.publishFiles(workspaceId, [...sourceWorkIds])
  }
  await deps.scheduleCleanup(deps.db)
  return failed
}

export async function scheduleWorkspaceFileCleanup(
  db: LocalDb,
  scheduleRetry: (at: number) => Promise<void>,
): Promise<void> {
  const bounds = workspaceFileCleanupBounds(db)
  const soon = Date.now() + 1000
  const clamp = (at: number) => Math.max(at, soon)
  const times = [
    ...(bounds.deletingCount > 0 ? [soon] : []),
    ...(bounds.readyAt === null ? [] : [clamp(bounds.readyAt)]),
    ...(bounds.deletedAt === null ? [] : [clamp(bounds.deletedAt)]),
    ...(bounds.uploadingAt === null
      ? []
      : [clamp(bounds.uploadingAt + WORKSPACE_FILE_UPLOAD_GRACE_MS)]),
  ]
  if (times.length === 0) return
  await scheduleRetry(Math.min(...times))
}
