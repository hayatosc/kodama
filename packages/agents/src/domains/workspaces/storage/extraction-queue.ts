import type { WorkspaceEvidenceQuote, WorkspaceEvidenceSource } from '../types.ts'
import type { LocalDb } from '../../object-storage/db.ts'
import { queries } from '../../object-storage/queries/index.ts'
import { parseMessage } from './rows.ts'

export function markWorkspaceExtractionPending(
  db: LocalDb,
  workspaceId: string,
  through: number,
  flushAfter: number,
): { pendingThrough: number; enqueuedThrough: number; flushAfter: number } {
  const row = queries.markWorkspaceExtractionPending.runSync(db.sql, {
    workspaceId,
    through,
    flushAfter,
  })
  if (row === null) throw new Error('workspace_extraction_mark_failed')
  return row
}

export function extendWorkspaceExtractionPending(
  db: LocalDb,
  workspaceId: string,
  through: number,
): { pendingThrough: number; enqueuedThrough: number; flushAfter: number } | undefined {
  return (
    queries.extendWorkspaceExtractionPending.runSync(db.sql, { workspaceId, through }) ?? undefined
  )
}

export function workspaceExtractionState(
  db: LocalDb,
  workspaceId: string,
): { pendingThrough: number; enqueuedThrough: number; flushAfter: number } {
  return (
    queries.getWorkspaceExtraction.runSync(db.sql, { workspaceId }) ?? {
      pendingThrough: 0,
      enqueuedThrough: 0,
      flushAfter: 0,
    }
  )
}

export function rewindWorkspaceExtraction(db: LocalDb, workspaceId: string): void {
  queries.rewindWorkspaceExtraction.runSync(db.sql, { workspaceId })
}

export function setWorkspaceExtractionEnqueued(
  db: LocalDb,
  workspaceId: string,
  through: number,
): void {
  queries.setWorkspaceExtractionEnqueued.runSync(db.sql, { workspaceId, through })
}

export function workspaceEvidenceMeta(
  db: LocalDb,
  request: { from: number; to: number },
): WorkspaceEvidenceSource | undefined {
  const rows = queries.listWorkspaceMessageMeta.runSync(db.sql, {
    fromSeq: request.from,
    toSeq: request.to,
  })
  if (rows.length !== 1) return undefined
  const row = rows[0]
  if (row === undefined || row.actorKind !== 'operator') return undefined
  let mentions: string[] = []
  try {
    const parsed: unknown = JSON.parse(row.mentionsJson)
    if (Array.isArray(parsed))
      mentions = parsed.filter((item): item is string => typeof item === 'string')
  } catch {
    return undefined
  }
  return {
    seq: row.seq,
    messageId: row.messageId,
    content: row.content,
    actorKind: 'operator',
    actorAgentId: row.actorAgentId,
    mentions,
    everyone: row.everyone !== 0,
    replyToMessageId: row.replyToMessageId,
    createdAt: row.createdAt,
  }
}

export function readWorkspaceEvidenceQuote(
  db: LocalDb,
  request: { from: number; to: number; messageId: string },
): WorkspaceEvidenceQuote | undefined {
  const meta = workspaceEvidenceMeta(db, request)
  if (meta === undefined || meta.messageId !== request.messageId) return undefined
  const row = queries.getWorkspaceMessageById.runSync(db.sql, { messageId: request.messageId })
  if (row === null) return undefined
  const message = parseMessage(row)
  if (message.seq < request.from || message.seq > request.to) return undefined
  return { seq: message.seq, messageId: message.messageId, content: message.content }
}
