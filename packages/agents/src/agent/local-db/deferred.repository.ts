/**
 * Durable persistence for deferred tool-call approvals (`kodama_deferred_calls`), enabling
 * non-blocking operator sign-off without holding an active turn open.
 *
 * @see docs/agents.md — Tool approvals
 * @module
 */
import { parseEnum } from '../../lib/reylo.ts'
import { uuidv7 } from '../../lib/uuid.ts'
import type { AgentPermissions, DeferredCallView } from '../../protocol.ts'
import type { LocalDb } from './local.ts'
import { queries } from './queries/index.ts'

/** Default expiration window (24 hours) for an unanswered tool approval request. */
const DEFERRED_CALL_TTL_MS = 24 * 60 * 60 * 1000

const MCP_MODEL_NAME = /^mcp_[a-f0-9]{20}_[a-f0-9]{20}$/u

const DEFERRED_CALL_STATES = ['pending', 'approved', 'denied', 'consumed', 'expired'] as const

/** Permitted lifecycle state of a deferred tool call approval. */
type DeferredCallState = (typeof DEFERRED_CALL_STATES)[number]

/** A deferred tool call row. */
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

/** Mark expired pending approvals so they cannot be accidentally approved or executed later. */
export function expireDeferredCalls(db: LocalDb, now: number): number {
  return queries.updateExpireDeferredCalls.runSync(db.sql, {
    decidedAt: now,
    expiresBefore: now,
  }).length
}

/**
 * Expire pending or approved MCP deferred calls whose tool selection was removed or whose
 * pinned definition, destination revision or credential changed.
 */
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

/**
 * Persist a pending deferred tool call atomically; idempotent on `sourceTask` so tool replay
 * returns the same `approvalId`.
 */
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

/** Fetch a deferred call by its `approvalId`, expiring stale rows first. */
export function getDeferredCall(db: LocalDb, approvalId: string, now: number) {
  expireDeferredCalls(db, now)
  const row = queries.getDeferredCallById.runSync(db.sql, { approvalId })
  return row === null
    ? undefined
    : {
        ...parseDeferredCallRow(row),
        inputEntries: row.inputEntries,
        decisionVersion: row.decisionVersion,
        agentPermissions:
          row.agentPermissions === null
            ? undefined
            : parseEnum(['standard', 'ask', 'web'], row.agentPermissions, 'agent permissions'),
      }
}

/** Find a matching, unexpired authorization without consuming it before authority is checked. */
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

/**
 * Consume an approved deferred call matching `(toolName, toolDigest, argumentsJson)` atomically so
 * one approval authorizes exactly one execution against the reviewed tool definition.
 */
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

/** Consume this decision only; a concurrent identical call may have a different approval. */
export function consumeApprovalById(db: LocalDb, approvalId: string, now: number) {
  const updated = queries.updateConsumeDeferredCall.runSync(db.sql, { approvalId, now })
  return updated === null ? undefined : parseDeferredCallRow(updated)
}

/** Record an operator decision inside an existing SQLite transaction. */
export function decideDeferredCallInTx(
  tx: LocalDb,
  approvalId: string,
  decision: 'approve' | 'deny',
  note: string | undefined,
  now: number,
  decisionVersion?: number,
  agentPermissions?: AgentPermissions,
): { row: DeferredCallRow; alreadyDecided: boolean } {
  expireDeferredCalls(tx, now)
  const raw = queries.getDeferredCallById.runSync(tx.sql, { approvalId })
  if (raw === null) throw new Error('approval_not_found')
  const row = parseDeferredCallRow(raw)
  if (agentPermissions !== undefined && (row.toolName !== 'create_agent' || decision !== 'approve'))
    throw new TypeError('Unexpected agent permissions')
  const targetState = decision === 'approve' ? 'approved' : 'denied'
  if (row.state === targetState || (row.state === 'consumed' && decision === 'approve')) {
    if (agentPermissions !== undefined && raw.agentPermissions !== agentPermissions)
      throw new Error('approval_permissions_conflict')
    return { row, alreadyDecided: true }
  }
  if (row.state !== 'pending') {
    throw new Error(`approval_not_pending:${row.state}`)
  }
  const updated = queries.updateDecideDeferredCall.runSync(tx.sql, {
    decisionVersion: decisionVersion ?? null,
    agentPermissions: agentPermissions ?? null,
    state: targetState,
    operatorNote: note ?? null,
    decidedAt: now,
    approvalId,
  })
  if (updated === null) throw new Error('approval_not_pending')
  return { row: parseDeferredCallRow(updated), alreadyDecided: false }
}

/** Record an operator decision (`approve` or `deny`) on a pending deferred call. */
export function decideDeferredCall(
  db: LocalDb,
  approvalId: string,
  decision: 'approve' | 'deny',
  note: string | undefined,
  now: number,
): { row: DeferredCallRow; alreadyDecided: boolean } {
  return db.transactionSync(() => decideDeferredCallInTx(db, approvalId, decision, note, now))
}

/** Pending non-expired deferred calls for `attention()` projection, oldest first. */
export function pendingDeferredCalls(db: LocalDb, now: number): DeferredCallRow[] {
  expireDeferredCalls(db, now)
  return queries.listPendingDeferredCalls.runSync(db.sql, { now }).map(parseDeferredCallRow)
}

/** Project a stored call without its private execution binding. */
export function deferredCallView(row: DeferredCallRow): DeferredCallView {
  return {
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

/** Read pending calls independently of the recent decision history. */
export function pendingApprovalPage(db: LocalDb, now: number, after: string, limit: number) {
  // Settle overdue rows like every other read path (getDeferredCall, listDeferredCalls):
  // filtering by expiresAt alone would resurrect the card if the clock moved back.
  expireDeferredCalls(db, now)
  const rows = queries.listPendingApprovalPage.runSync(db.sql, { now, after, limit: limit + 1 })
  const calls = rows.slice(0, limit).map((row) => deferredCallView(parseDeferredCallRow(row)))
  const cursor = calls.at(-1)?.approvalId
  return { calls, ...(rows.length > limit && cursor ? { nextCursor: cursor } : {}) }
}

/** Recent deferred calls (newest first) for inspection via RPC. */
export function listDeferredCalls(db: LocalDb, now: number, limit = 50): DeferredCallRow[] {
  expireDeferredCalls(db, now)
  return queries.listDeferredCalls.runSync(db.sql, { limit }).map(parseDeferredCallRow)
}
