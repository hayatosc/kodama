import type {
  MarkWorkspaceReadInput,
  WorkspaceHistoryInput,
  WorkspaceHistoryState,
} from '../types.ts'
import type { LocalDb } from '../../object-storage/db.ts'
import { queries } from '../../object-storage/queries/index.ts'
import {
  parseMessage,
  pendingWorkspaceRoutes,
  turnsForMessages,
  workspaceReadPosition,
} from './rows.ts'
import { bumpRevision } from './state.ts'

export function workspaceHistory(db: LocalDb, input: WorkspaceHistoryInput): WorkspaceHistoryState {
  const rows =
    input.before === undefined
      ? queries.listWorkspaceMessages.runSync(db.sql, { limit: input.limit + 1 })
      : queries.listWorkspaceMessagesBefore.runSync(db.sql, {
          before: input.before,
          limit: input.limit + 1,
        })
  const hasMore = rows.length > input.limit
  const selected = hasMore ? rows.slice(0, input.limit) : rows
  const messages = selected.map(parseMessage).reverse()
  const turns = turnsForMessages(
    db,
    messages.map((message) => message.messageId),
  )
  const oldest = messages[0]
  return {
    messages,
    turns,
    routingMessageIds: pendingWorkspaceRoutes(db),
    ...(hasMore && oldest !== undefined ? { nextBefore: oldest.seq } : {}),
    readPosition: workspaceReadPosition(db, 'operator'),
  }
}

export function markWorkspaceRead(db: LocalDb, input: MarkWorkspaceReadInput, now: number): number {
  return db.transactionSync(() => {
    const latest = queries.getLatestWorkspaceSeq.runSync(db.sql)?.seq ?? 0
    const target = Math.min(input.lastReadSeq, latest)
    const previous = workspaceReadPosition(db, 'operator')
    queries.upsertWorkspaceRead.runSync(db.sql, {
      readerId: 'operator',
      lastReadSeq: target,
      updatedAt: now,
    })
    if (target !== previous) bumpRevision(db)
    return workspaceReadPosition(db, 'operator')
  })
}
