import { parseStoredAvatar } from '../../avatar.ts'
import { parseEnum } from '../../lib/reylo.ts'
import { stableArgsJson } from '../../lib/stable-args-json.ts'
import { isUuid, uuidv7 } from '../../lib/uuid.ts'
import type { CreateAgentOverrides, DeferredCallView } from '../../protocol.ts'
import type { LocalDb } from './local.ts'
import { queries } from './queries/index.ts'

const DEFERRED_CALL_TTL_MS = 24 * 60 * 60 * 1000

const MCP_MODEL_NAME = /^mcp_[a-f0-9]{20}_[a-f0-9]{20}$/u

const DEFERRED_CALL_STATES = ['pending', 'approved', 'denied', 'consumed', 'expired'] as const

type DeferredCallState = (typeof DEFERRED_CALL_STATES)[number]

interface DeferredCallRow {
  approvalId: string
  toolName: string
  toolDigest: string | null
  argumentsJson: string
  reason: string
  sourceTask: string
  state: DeferredCallState
  operatorNote: string | null
  createdAt: number
  expiresAt: number
  decidedAt: number | null
}

function parseDeferredCallRow(row: {
  approvalId: string
  toolName: string
  toolDigest: string | null
  argumentsJson: string
  reason: string
  sourceTask: string
  state: string
  operatorNote: string | null
  createdAt: number
  expiresAt: number
  decidedAt: number | null
}): DeferredCallRow {
  return {
    ...row,
    state: parseEnum(DEFERRED_CALL_STATES, row.state, 'deferred call state'),
  }
}

export function expireDeferredCalls(db: LocalDb, now: number): number {
  return queries.updateExpireDeferredCalls.runSync(db.sql, {
    decidedAt: now,
    expiresBefore: now,
  }).length
}

export function invalidateMcpDeferredCalls(
  db: LocalDb,
  activeDigests: ReadonlyMap<string, string>,
  now: number,
): number {
  return db.transactionSync(() => {
    const candidates = queries.listMcpDeferredCandidates.runSync(db.sql)
    const staleIds = candidates
      .filter((row) => {
        if (!MCP_MODEL_NAME.test(row.toolName)) return false
        const activeDigest = activeDigests.get(row.toolName)
        return activeDigest === undefined || activeDigest !== row.toolDigest
      })
      .map((row) => row.approvalId)
    if (staleIds.length === 0) return 0
    return queries.updateExpireDeferredCallsByIds.runSync(db.sql, {
      decidedAt: now,
      idsJson: JSON.stringify(staleIds),
    }).length
  })
}

export function createDeferredCall(
  db: LocalDb,
  input: {
    toolName: string
    inputEntries?: string
    toolDigest?: string | null
    argumentsJson: string
    reason: string
    sourceTask: string
  },
  now: number,
): DeferredCallRow {
  return db.transactionSync(() => {
    const existing = queries.getDeferredCallBySourceTask.runSync(db.sql, {
      sourceTask: input.sourceTask,
    })
    if (existing !== null) return parseDeferredCallRow(existing)
    return parseDeferredCallRow(
      queries.insertDeferredCall.runSync(db.sql, {
        approvalId: uuidv7(),
        inputEntries: input.inputEntries ?? null,
        toolName: input.toolName,
        toolDigest: input.toolDigest ?? null,
        argumentsJson: input.argumentsJson,
        reason: input.reason,
        sourceTask: input.sourceTask,
        createdAt: now,
        expiresAt: now + DEFERRED_CALL_TTL_MS,
      }),
    )
  })
}

export function hasDeferredInput(db: LocalDb, entryId: number) {
  return (
    queries.getDeferredCallByInput.runSync(db.sql, { inputs: JSON.stringify([entryId]) }) !== null
  )
}

export function getDeferredCall(db: LocalDb, approvalId: string, now: number) {
  expireDeferredCalls(db, now)
  const row = queries.getDeferredCallById.runSync(db.sql, { approvalId })
  if (row === null) return undefined
  const agentAvatar = parseStoredAvatar(row.agentAvatarJson)
  return {
    ...parseDeferredCallRow(row),
    inputEntries: row.inputEntries,
    decisionVersion: row.decisionVersion,
    overrides: {
      ...(row.agentPermissions !== null && {
        agentPermissions: parseEnum(
          ['standard', 'ask', 'web'],
          row.agentPermissions,
          'agent permissions',
        ),
      }),
      ...(agentAvatar && { agentAvatar }),
    } satisfies CreateAgentOverrides,
  }
}

export function approvedCall(
  db: LocalDb,
  toolName: string,
  argumentsJson: string,
  now: number,
  toolDigest: string | null,
) {
  const match =
    toolDigest !== null
      ? queries.getApprovedCallWithDigest.runSync(db.sql, {
          toolName,
          toolDigest,
          argumentsJson,
          now,
        })
      : queries.getApprovedCallNullDigest.runSync(db.sql, { toolName, argumentsJson, now })
  return match === null ? undefined : parseDeferredCallRow(match)
}

export function wasDenied(db: LocalDb, toolName: string, argumentsJson: string): boolean {
  return queries.getDeniedCall.runSync(db.sql, { toolName, argumentsJson }) !== null
}

export function consumeApprovedCall(
  db: LocalDb,
  toolName: string,
  argumentsJson: string,
  now: number,
  toolDigest: string | null = null,
): DeferredCallRow | undefined {
  return db.transactionSync(() => {
    const match = approvedCall(db, toolName, argumentsJson, now, toolDigest)
    if (!match) return undefined
    return consumeApprovalById(db, match.approvalId, now)
  })
}

export function consumeApprovalById(db: LocalDb, approvalId: string, now: number) {
  const updated = queries.updateConsumeDeferredCall.runSync(db.sql, { approvalId, now })
  return updated === null ? undefined : parseDeferredCallRow(updated)
}

export function decideDeferredCallInTx(
  tx: LocalDb,
  approvalId: string,
  decision: 'approve' | 'deny',
  note: string | undefined,
  now: number,
  decisionVersion?: number,
  { agentPermissions, agentAvatar }: CreateAgentOverrides = {},
): { row: DeferredCallRow; alreadyDecided: boolean } {
  expireDeferredCalls(tx, now)
  const raw = queries.getDeferredCallById.runSync(tx.sql, { approvalId })
  if (raw === null) throw new Error('approval_not_found')
  const row = parseDeferredCallRow(raw)
  const overridden = agentPermissions !== undefined || agentAvatar !== undefined
  if (overridden && (row.toolName !== 'create_agent' || decision !== 'approve'))
    throw new TypeError('Unexpected agent overrides')
  const agentAvatarJson = agentAvatar === undefined ? null : stableArgsJson(agentAvatar)
  const targetState = decision === 'approve' ? 'approved' : 'denied'
  if (row.state === targetState || (row.state === 'consumed' && decision === 'approve')) {
    if (agentPermissions !== undefined && raw.agentPermissions !== agentPermissions)
      throw new Error('approval_permissions_conflict')
    if (agentAvatarJson !== null && raw.agentAvatarJson !== agentAvatarJson)
      throw new Error('approval_avatar_conflict')
    return { row, alreadyDecided: true }
  }
  if (row.state !== 'pending') {
    throw new Error(`approval_not_pending:${row.state}`)
  }
  const updated = queries.updateDecideDeferredCall.runSync(tx.sql, {
    decisionVersion: decisionVersion ?? null,
    agentPermissions: agentPermissions ?? null,
    agentAvatarJson,
    state: targetState,
    operatorNote: note ?? null,
    decidedAt: now,
    approvalId,
  })
  if (updated === null) throw new Error('approval_not_pending')
  return { row: parseDeferredCallRow(updated), alreadyDecided: false }
}

export function decideDeferredCall(
  db: LocalDb,
  approvalId: string,
  decision: 'approve' | 'deny',
  note: string | undefined,
  now: number,
): { row: DeferredCallRow; alreadyDecided: boolean } {
  return db.transactionSync(() => decideDeferredCallInTx(db, approvalId, decision, note, now))
}

export function pendingDeferredCalls(db: LocalDb, now: number) {
  expireDeferredCalls(db, now)
  return queries.listPendingDeferredCalls.runSync(db.sql, { now })
}

export function contactTargetId(row: DeferredCallRow): string | undefined {
  return row.toolName === 'contact_agent' && row.toolDigest && isUuid(row.toolDigest)
    ? row.toolDigest
    : undefined
}

export function deferredCallView(row: DeferredCallRow): DeferredCallView {
  const targetAgentId = contactTargetId(row)
  return {
    ...(targetAgentId && { targetAgentId }),
    approvalId: row.approvalId,
    toolName: row.toolName,
    argumentsJson: row.argumentsJson,
    reason: row.reason,
    state: row.state,
    ...(row.operatorNote === null ? {} : { operatorNote: row.operatorNote }),
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    ...(row.decidedAt === null ? {} : { decidedAt: row.decidedAt }),
  }
}

export function pendingApprovalPage(db: LocalDb, now: number, after: string, limit: number) {
  expireDeferredCalls(db, now)
  const rows = queries.listPendingApprovalPage.runSync(db.sql, { now, after, limit: limit + 1 })
  const calls = rows.slice(0, limit).map((row) => deferredCallView(parseDeferredCallRow(row)))
  const cursor = calls.at(-1)?.approvalId
  const decisions = queries.listRecentDecisions.runSync(db.sql).map(({ approvalId, state }) => ({
    approvalId,
    state: parseEnum(DEFERRED_CALL_STATES, state, 'deferred call state'),
  }))
  return { calls, decisions, ...(rows.length > limit && cursor ? { nextCursor: cursor } : {}) }
}

export function listDeferredCalls(db: LocalDb, now: number, limit = 50): DeferredCallRow[] {
  expireDeferredCalls(db, now)
  return queries.listDeferredCalls.runSync(db.sql, { limit }).map(parseDeferredCallRow)
}
