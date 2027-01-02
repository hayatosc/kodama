import type { WorkspaceWorkLink } from '../types.ts'
import type { LocalDb } from '../../object-storage/db.ts'
import { queries } from '../../object-storage/queries/index.ts'
import { parseTurn } from './rows.ts'

export function workspacePrimaryMessageId(db: LocalDb, messageId: string): string | undefined {
  const turns = queries.listWorkspaceTurnsByMessage.runSync(db.sql, { messageId }).map(parseTurn)
  return (
    turns.find(
      (turn) =>
        !turn.optional &&
        turn.slot === 0 &&
        turn.state === 'completed' &&
        turn.resultMessageId !== null,
    )?.resultMessageId ?? undefined
  )
}

export function upsertWorkspaceWorkLink(db: LocalDb, link: WorkspaceWorkLink): boolean {
  const row = queries.upsertWorkspaceWorkLink.runSync(db.sql, {
    workId: link.workId,
    workspaceId: link.workspaceId,
    assigneeAgentId: link.assigneeAgentId,
    memberGeneration: link.memberGeneration,
    title: link.title,
    status: link.status,
    revision: link.revision,
    updatedAt: link.updatedAt,
  })
  return row !== null
}

export function listWorkspaceWorkLinks(db: LocalDb, workspaceId: string): WorkspaceWorkLink[] {
  return queries.listWorkspaceWorkLinks.runSync(db.sql, { workspaceId })
}
