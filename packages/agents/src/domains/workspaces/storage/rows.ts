import { parseEnum, parseJsonValue } from '../../../shared/reylo.ts'
import type { WorkspaceMessageRecord, WorkspaceTurnRecord } from '../types.ts'
import type { LocalDb } from '../../object-storage/db.ts'
import { queries } from '../../object-storage/queries/index.ts'

const WORKSPACE_ACTOR_KINDS = ['operator', 'agent', 'system'] as const
const WORKSPACE_TURN_STATES = ['pending', 'running', 'completed', 'failed', 'cancelled'] as const

export interface WorkspaceMessageRow {
  seq: number
  messageId: string
  requestId: string
  payloadHash: string
  workId: string | null
  workReportReceipt: string | null
  actorKind: string
  actorAgentId: string | null
  actorDisplayName: string | null
  actorAvatarJson: string | null
  content: string
  context: string | null
  mentionsJson: string
  everyone: number
  silence: number
  replyToMessageId: string | null
  turnId: string | null
  createdAt: number
}

export interface WorkspaceTurnRow {
  turnId: string
  messageId: string
  agentId: string
  state: string
  attempt: number
  createdAt: number
  startedAt: number | null
  settledAt: number | null
  error: string | null
  resultMessageId: string | null
  retryOfTurnId: string | null
  partialText: string
  roundId: string
  slot: number
  memberGeneration: number
  optional: number
  declined: number
}

function parseMentions(raw: string): string[] {
  const value: unknown = parseJsonValue(raw)
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new TypeError('workspace_mentions_invalid')
  }
  return value
}

export function parseMessage(row: WorkspaceMessageRow): WorkspaceMessageRecord {
  return {
    seq: row.seq,
    messageId: row.messageId,
    requestId: row.requestId,
    payloadHash: row.payloadHash,
    ...(row.workId === null ? {} : { workId: row.workId }),
    actorKind: parseEnum(WORKSPACE_ACTOR_KINDS, row.actorKind, 'workspace actor kind'),
    actorAgentId: row.actorAgentId,
    actorDisplayName: row.actorDisplayName,
    actorAvatarJson: row.actorAvatarJson,
    content: row.content,
    context: row.context,
    mentions: parseMentions(row.mentionsJson),
    everyone: row.everyone !== 0,
    silence: row.silence !== 0,
    replyToMessageId: row.replyToMessageId,
    turnId: row.turnId,
    createdAt: row.createdAt,
  }
}

export function parseTurn(row: WorkspaceTurnRow): WorkspaceTurnRecord {
  return {
    ...row,
    state: parseEnum(WORKSPACE_TURN_STATES, row.state, 'workspace turn state'),
    optional: row.optional !== 0,
    declined: row.declined !== 0,
  }
}

export function workspaceMessageByRequest(
  db: LocalDb,
  requestId: string,
): WorkspaceMessageRecord | undefined {
  const row = queries.getWorkspaceMessageByRequest.runSync(db.sql, { requestId })
  return row === null ? undefined : parseMessage(row)
}

export function workspaceMessageById(
  db: LocalDb,
  messageId: string,
): WorkspaceMessageRecord | undefined {
  const row = queries.getWorkspaceMessageById.runSync(db.sql, { messageId })
  return row === null ? undefined : parseMessage(row)
}

export function turnsByMessage(db: LocalDb, messageId: string): WorkspaceTurnRecord[] {
  return queries.listWorkspaceTurnsByMessage.runSync(db.sql, { messageId }).map(parseTurn)
}

export function turnsForMessages(
  db: LocalDb,
  messageIds: readonly string[],
): WorkspaceTurnRecord[] {
  if (messageIds.length === 0) return []
  return queries.listWorkspaceTurnsForMessages
    .runSync(db.sql, { messageIdsJson: JSON.stringify(messageIds) })
    .map(parseTurn)
}

export function workspaceTurnById(db: LocalDb, turnId: string): WorkspaceTurnRecord | undefined {
  const row = queries.getWorkspaceTurnById.runSync(db.sql, { turnId })
  return row === null ? undefined : parseTurn(row)
}

export function workspaceTurn(db: LocalDb, turnId: string): WorkspaceTurnRecord | undefined {
  return workspaceTurnById(db, turnId)
}

export function latestTurnForAgent(
  db: LocalDb,
  messageId: string,
  agentId: string,
): WorkspaceTurnRecord | undefined {
  const row = queries.getLatestWorkspaceTurn.runSync(db.sql, { messageId, agentId })
  return row === null ? undefined : parseTurn(row)
}

export interface WorkspaceRouteRecord {
  messageId: string
  state: 'selecting' | 'planning' | 'planned' | 'cancelled' | 'failed'
  candidates: string[]
  generations: Record<string, number>
  selected: { primaryAgentId: string; optionalAgentId?: string } | null
  createdAt: number
  updatedAt: number
}

export function parseRoute(row: {
  messageId: string
  state: string
  candidatesJson: string
  generationsJson: string
  selectedJson: string | null
  createdAt: number
  updatedAt: number
}): WorkspaceRouteRecord {
  const candidates = parseJsonValue(row.candidatesJson)
  if (!Array.isArray(candidates) || candidates.some((item) => typeof item !== 'string')) {
    throw new TypeError('workspace_route_candidates_invalid')
  }
  const generationsValue = parseJsonValue(row.generationsJson)
  const generations: Record<string, number> =
    typeof generationsValue === 'object' &&
    generationsValue !== null &&
    !Array.isArray(generationsValue)
      ? Object.fromEntries(
          Object.entries(generationsValue).filter(
            (entry): entry is [string, number] => typeof entry[1] === 'number',
          ),
        )
      : {}
  const selectedValue = row.selectedJson === null ? null : parseJsonValue(row.selectedJson)
  const selected =
    selectedValue === null || typeof selectedValue !== 'object' || selectedValue === undefined
      ? null
      : (() => {
          if (
            !('primaryAgentId' in selectedValue) ||
            typeof selectedValue.primaryAgentId !== 'string'
          ) {
            throw new TypeError('workspace_route_selection_invalid')
          }
          const optionalAgentId =
            'optionalAgentId' in selectedValue && typeof selectedValue.optionalAgentId === 'string'
              ? selectedValue.optionalAgentId
              : undefined
          return {
            primaryAgentId: selectedValue.primaryAgentId,
            ...(optionalAgentId === undefined ? {} : { optionalAgentId }),
          }
        })()
  return {
    messageId: row.messageId,
    state: parseEnum(
      ['selecting', 'planning', 'planned', 'cancelled', 'failed'] as const,
      row.state,
      'workspace route state',
    ),
    candidates,
    generations,
    selected,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export function workspaceRoute(db: LocalDb, messageId: string): WorkspaceRouteRecord | undefined {
  const row = queries.getWorkspaceRoute.runSync(db.sql, { messageId })
  return row === null ? undefined : parseRoute(row)
}

export function selectingWorkspaceRoutes(db: LocalDb): string[] {
  return queries.listSelectingWorkspaceRoutes.runSync(db.sql).map((row) => row.messageId)
}

export function planningWorkspaceRoutes(db: LocalDb): string[] {
  return queries.listPlanningWorkspaceRoutes.runSync(db.sql).map((row) => row.messageId)
}

export function pendingWorkspaceRoutes(db: LocalDb): string[] {
  return queries.listPendingWorkspaceRoutes.runSync(db.sql).map((row) => row.messageId)
}

export function latestPrimaryTurn(db: LocalDb, messageId: string): WorkspaceTurnRecord | undefined {
  return turnsByMessage(db, messageId)
    .filter((turn) => !turn.optional && turn.slot === 0)
    .toSorted((left, right) => right.attempt - left.attempt || right.createdAt - left.createdAt)[0]
}

export function workspaceReadPosition(db: LocalDb, readerId: string): number {
  return queries.getWorkspaceRead.runSync(db.sql, { readerId })?.lastReadSeq ?? 0
}
