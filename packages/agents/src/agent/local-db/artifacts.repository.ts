import type { ArtifactAvailability, ArtifactMetadata } from '../../contracts.ts'
import { parseEnum } from '../../lib/reylo.ts'
import type { LocalDb } from './local.ts'
import { queries } from './queries/index.ts'

const ARTIFACT_STATES = ['uploading', 'ready', 'deleting'] as const

type ArtifactState = (typeof ARTIFACT_STATES)[number]

interface ArtifactRow {
  id: string
  filename: string
  mediaType: string
  size: number
  storageKey: string
  state: ArtifactState
  sourceTask: string | null
  createdAt: number
  expiresAt: number
}

export const ARTIFACT_UPLOAD_GRACE_MS = 60_000

function parseArtifactRow(row: {
  id: string
  filename: string
  mediaType: string
  size: number
  storageKey: string
  state: string
  sourceTask: string | null
  createdAt: number
  expiresAt: number
}): ArtifactRow {
  return {
    ...row,
    state: parseEnum(ARTIFACT_STATES, row.state, 'artifact state'),
  }
}

export function reserveArtifact(db: LocalDb, row: ArtifactRow): void {
  queries.insertArtifact.runSync(db.sql, row)
}

export function artifactRow(db: LocalDb, id: string): ArtifactRow | undefined {
  const row = queries.getArtifactById.runSync(db.sql, { id })
  return row === null || row.deletedAt !== null ? undefined : parseArtifactRow(row)
}

/** The key of the stored bytes, also of a deleted file that can still be brought back. */
export function artifactStorageKey(db: LocalDb, id: string): string | undefined {
  return queries.getArtifactById.runSync(db.sql, { id })?.storageKey
}

export function readyArtifact(db: LocalDb, id: string): void {
  queries.updateReadyArtifact.runSync(db.sql, { id })
}

export function trashArtifact(db: LocalDb, id: string, now: number, until: number): void {
  queries.updateTrashedArtifact.runSync(db.sql, { id, now, until })
}

export function untrashArtifact(db: LocalDb, id: string, now: number, retention: number): void {
  queries.restoreArtifact.runSync(db.sql, { id, now, retention })
}

export function trashedFilename(db: LocalDb, id: string, now: number): string | undefined {
  const row = queries.getArtifactDeletion.runSync(db.sql, { id, now })
  return row === null || row.deletedAt === null ? undefined : row.filename
}

export function artifactAvailability(db: LocalDb, id: string, now: number): ArtifactAvailability {
  const row = queries.getArtifactDeletion.runSync(db.sql, { id, now })
  if (row === null) return 'gone'
  return row.deletedAt === null ? 'available' : 'deleted'
}

export function deletingArtifact(db: LocalDb, id: string): void {
  queries.updateDeletingArtifact.runSync(db.sql, { id })
}

export function forgetArtifact(db: LocalDb, id: string): void {
  queries.deleteArtifact.runSync(db.sql, { id })
}

export function artifactMetadata(row: ArtifactRow): ArtifactMetadata {
  return {
    artifactId: row.id,
    filename: row.filename,
    mediaType: row.mediaType,
    size: row.size,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
  }
}

export function listArtifacts(db: LocalDb, page: { cursor?: string; limit: number }, now: number) {
  return queries.listReadyArtifacts
    .runSync(db.sql, {
      cursor: page.cursor ? page.cursor : null,
      now,
      limit: page.limit,
    })
    .map((row) => artifactMetadata(parseArtifactRow(row)))
}

export function recentArtifacts(db: LocalDb, limit: number, now: number) {
  return queries.listRecentArtifacts.runSync(db.sql, { now, limit })
}

export function artifactCleanupRows(db: LocalDb, now: number): ArtifactRow[] {
  return queries.listArtifactCleanupRows
    .runSync(db.sql, {
      now,
      uploadBefore: now - ARTIFACT_UPLOAD_GRACE_MS,
    })
    .map(parseArtifactRow)
}

export function nextArtifactCleanup(db: LocalDb, now: number): number | undefined {
  const times = ARTIFACT_STATES.map((state) => {
    const row = queries.getArtifactCleanupBounds.runSync(db.sql, { state })
    if (row.expiresAt === null || row.createdAt === null) return undefined
    if (state === 'deleting') return now
    return state === 'uploading'
      ? Math.min(row.expiresAt, row.createdAt + ARTIFACT_UPLOAD_GRACE_MS)
      : row.expiresAt
  }).filter((at) => at !== undefined)
  return times.length ? Math.min(...times) : undefined
}
