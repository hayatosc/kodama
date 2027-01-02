import type { WorkspaceExtractionPage } from '../types.ts'
import type { LocalDb } from '../../object-storage/db.ts'
import { queries } from '../../object-storage/queries/index.ts'
import { parseMessage } from './rows.ts'
import { workspaceState } from './state.ts'

export function readWorkspaceExtractionEntries(
  db: LocalDb,
  request: { after: number; limit: number; throughEntry?: number },
): WorkspaceExtractionPage {
  const state = workspaceState(db)
  if (state === undefined) return { entries: [], through: request.after, end: true }
  const limit = Math.min(Math.max(1, request.limit), 200)
  const through = Math.min(request.throughEntry ?? state.lastMessageSeq, state.lastMessageSeq)
  const rows = queries.listWorkspaceMessagesAfter.runSync(db.sql, {
    afterSeq: request.after,
    throughSeq: through,
    limit,
  })
  const entries = rows.map((row) => {
    const message = parseMessage(row)
    const mentions = message.mentions
    const actorKind = message.actorKind === 'agent' ? ('agent' as const) : ('operator' as const)
    const meta: string[] = [
      actorKind === 'agent' ? `agent=${message.actorAgentId ?? ''}` : 'operator',
    ]
    if (mentions.length > 0) meta.push(`mentions=${mentions.join(',')}`)
    if (message.everyone) meta.push('everyone')
    if (message.replyToMessageId !== null) meta.push(`replyTo=${message.replyToMessageId}`)
    return {
      id: message.seq,
      role: actorKind === 'agent' ? ('peer' as const) : ('user' as const),
      text: `[${meta.join(' ')}] ${message.content}`,
      source: {
        actorKind,
        actorAgentId: message.actorAgentId,
        mentions,
        everyone: message.everyone,
        replyToMessageId: message.replyToMessageId,
      },
    }
  })
  const lastSeq = rows.at(-1)?.seq ?? request.after
  const end = rows.length < limit || lastSeq >= through
  return { entries, through: end ? Math.max(request.after, through) : lastSeq, end }
}
