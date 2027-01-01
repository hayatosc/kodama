import * as v from 'valibot'
import { utf8ByteLength } from '@earendil-works/chord/output'
import { LARGE_TOOL_OUTPUT_BYTES, preview, TOOL_OUTPUT_BYTES } from '../../../shared/tool-output.ts'
import { EXTENSION_RETENTION_MS } from '../../../protocol/contracts.ts'
import type { ContactResult } from '../../../protocol/contracts.ts'
import { parseEnum, parseJsonValue } from '../../../shared/reylo.ts'
import { uuidv7 } from '../../../shared/uuid.ts'
import type { LocalDb } from './db.ts'
import { insertNotificationRow } from './notifications.ts'
import { queries } from './queries/index.ts'

const CONTACT_STATES = ['dispatching', 'submitted', 'settled', 'failed'] as const

const outcomeSchema = v.picklist(['succeeded', 'failed', 'cancelled', 'unanswered'])
const contactResultSchema = v.object({
  outcome: outcomeSchema,
  approvalRequested: v.optional(v.boolean()),
  text: v.string(),
  truncated: v.boolean(),
  artifactIds: v.array(v.string()),
})

interface ContactRequest {
  id: string
  sourceTask: string
  sourceEntry: number
  arguments: string
  targetAgentId: string
  requestId: string
  content: string
  hop: number
  scheduledHop?: number
  state: (typeof CONTACT_STATES)[number]
  submissionId: number | null
  retryAt: number
  attempts: number
  result: ContactResult | null
  createdAt: number
  settledAt: number | null
  expiresAt: number | null
}

interface ContactReceipt {
  senderAgentId: string
  requestId: string
  submissionId: number
  result: ContactResult | null
  createdAt: number
  settledAt: number | null
  acknowledgedAt: number | null
  expiresAt: number | null
}

function parseContactResult(raw: string | null): ContactResult | null {
  return raw === null ? null : v.parse(contactResultSchema, parseJsonValue(raw))
}

function parseContactRequest(row: {
  id: string
  sourceTask: string
  sourceEntry: number
  arguments: string
  targetAgentId: string
  requestId: string
  content: string
  hop: number
  scheduledHop: number | null
  state: string
  submissionId: number | null
  retryAt: number
  attempts: number
  resultJson: string | null
  createdAt: number
  settledAt: number | null
  expiresAt: number | null
}): ContactRequest {
  return {
    id: row.id,
    sourceTask: row.sourceTask,
    sourceEntry: row.sourceEntry,
    arguments: row.arguments,
    targetAgentId: row.targetAgentId,
    requestId: row.requestId,
    content: row.content,
    hop: row.hop,
    ...(row.scheduledHop !== null && { scheduledHop: row.scheduledHop }),
    state: parseEnum(CONTACT_STATES, row.state, 'contact request state'),
    submissionId: row.submissionId,
    retryAt: row.retryAt,
    attempts: row.attempts,
    result: parseContactResult(row.resultJson),
    createdAt: row.createdAt,
    settledAt: row.settledAt,
    expiresAt: row.expiresAt,
  }
}

function parseContactReceipt(row: {
  senderAgentId: string
  requestId: string
  submissionId: number
  resultJson: string | null
  createdAt: number
  settledAt: number | null
  acknowledgedAt: number | null
  expiresAt: number | null
}): ContactReceipt {
  return {
    senderAgentId: row.senderAgentId,
    requestId: row.requestId,
    submissionId: row.submissionId,
    result: parseContactResult(row.resultJson),
    createdAt: row.createdAt,
    settledAt: row.settledAt,
    acknowledgedAt: row.acknowledgedAt,
    expiresAt: row.expiresAt,
  }
}

export function contactRequest(db: LocalDb, id: string): ContactRequest | undefined {
  const row = queries.getContactRequestById.runSync(db.sql, { id })
  return row === null ? undefined : parseContactRequest(row)
}

export function contactReplay(
  db: LocalDb,
  sourceTask: string,
  args: string,
): ContactRequest | undefined {
  const row = queries.getContactRequestBySourceTask.runSync(db.sql, { sourceTask })
  if (row === null) return undefined
  const parsed = parseContactRequest(row)
  if (parsed.arguments !== args) throw new TypeError('contact_replay_mismatch')
  return parsed
}

export function reserveContact(
  db: LocalDb,
  input: Pick<
    ContactRequest,
    | 'sourceTask'
    | 'sourceEntry'
    | 'arguments'
    | 'targetAgentId'
    | 'content'
    | 'hop'
    | 'scheduledHop'
  >,
  now: number,
  consumeApproval?: () => void,
): ContactRequest {
  return db.transactionSync(() => {
    const open = queries.getPendingContactsCount.runSync(db.sql).value
    if (open >= 100) throw new Error('contact_quota: maximum 100 pending contacts')
    consumeApproval?.()
    const id = uuidv7()
    return parseContactRequest(
      queries.insertContactRequest.runSync(db.sql, {
        ...input,
        scheduledHop: input.scheduledHop ?? null,
        id,
        requestId: `peer-${id}`,
        retryAt: now,
        createdAt: now,
      }),
    )
  })
}

export function pendingContacts(db: LocalDb) {
  return queries.listPendingContacts.runSync(db.sql)
}

export function actionableContacts(db: LocalDb, now: number, limit: number) {
  return queries.listActionableContacts.runSync(db.sql, { now, limit })
}

export function acceptContact(db: LocalDb, id: string, submissionId: number, now: number): void {
  queries.updateAcceptContact.runSync(db.sql, { id, submissionId, retryAt: now + 60_000 })
}

export function deferContact(db: LocalDb, id: string, now: number): void {
  const row = contactRequest(db, id)
  if (!row) return
  queries.updateDeferContact.runSync(db.sql, { id, retryAt: Math.max(row.retryAt, now + 60_000) })
}

export function retryContact(db: LocalDb, id: string, now: number): void {
  const row = contactRequest(db, id)
  if (!row || (row.settledAt !== null && row.retryAt === 0)) return
  queries.updateRetryContact.runSync(db.sql, {
    id,
    attempts: row.attempts + 1,
    retryAt: now + Math.min(3_600_000, 60_000 * 2 ** Math.min(row.attempts, 6)),
  })
}

export function settleContact(
  db: LocalDb,
  id: string,
  result: ContactResult,
  now: number,
  needsAck = true,
): void {
  db.transactionSync(() => {
    const row = queries.getContactRequestById.runSync(db.sql, { id })
    if (row === null || row.settledAt !== null) return
    queries.updateSettleContact.runSync(db.sql, {
      id,
      state: result.outcome === 'failed' ? 'failed' : 'settled',
      resultJson: JSON.stringify(result),
      settledAt: now,
      expiresAt: now + EXTENSION_RETENTION_MS,
      retryAt: needsAck ? now : 0,
    })
    insertNotificationRow(
      db,
      {
        source: 'contact',
        sourceId: id,
        outcome: result.outcome,
        summary: `Contact ${id} to agent ${row.targetAgentId}: ${result.outcome}.`,
        artifactIds: result.artifactIds,
      },
      now,
    )
  })
}

export function finishContactAcknowledgement(db: LocalDb, id: string): void {
  queries.updateFinishContactAck.runSync(db.sql, { id })
}

export function contactReceipt(
  db: LocalDb,
  senderAgentId: string,
  requestId: string,
): ContactReceipt | undefined {
  const row = queries.getContactReceipt.runSync(db.sql, { senderAgentId, requestId })
  return row === null ? undefined : parseContactReceipt(row)
}

export function reserveReceipt(
  db: LocalDb,
  senderAgentId: string,
  requestId: string,
  now: number,
): ContactReceipt {
  queries.insertContactReceipt.runSync(db.sql, { senderAgentId, requestId, createdAt: now })
  const row = contactReceipt(db, senderAgentId, requestId)
  if (!row) throw new Error('contact_receipt_missing')
  return row
}

export function pendingContactReceipts(db: LocalDb): ContactReceipt[] {
  return queries.listPendingContactReceipts.runSync(db.sql).map(parseContactReceipt)
}

export function updateReceipt(
  db: LocalDb,
  receipt: ContactReceipt,
  submissionId: number,
  result?: ContactResult,
  now = Date.now(),
): void {
  if (result) {
    queries.updateSettleContactReceipt.runSync(db.sql, {
      submissionId,
      resultJson: JSON.stringify(result),
      settledAt: now,
      senderAgentId: receipt.senderAgentId,
      requestId: receipt.requestId,
    })
    return
  }
  queries.updateContactReceiptSubmission.runSync(db.sql, {
    submissionId,
    senderAgentId: receipt.senderAgentId,
    requestId: receipt.requestId,
  })
}

export function acknowledgeReceipt(db: LocalDb, receipt: ContactReceipt, now: number): void {
  queries.updateAcknowledgeContactReceipt.runSync(db.sql, {
    acknowledgedAt: now,
    expiresAt: now + EXTENSION_RETENTION_MS,
    senderAgentId: receipt.senderAgentId,
    requestId: receipt.requestId,
  })
}

export function retainContacts(db: LocalDb, now: number): void {
  queries.updateExpireContactRequests.runSync(db.sql, { now })
  queries.updateExpireContactReceipts.runSync(db.sql, { now })
}

export function nextContactWake(db: LocalDb): number | undefined {
  return queries.getNextContactWake.runSync(db.sql).at ?? undefined
}

export function listContacts(db: LocalDb, cursor?: string, limit = 50) {
  const rows = queries.listContactRequests.runSync(db.sql, {
    cursor: cursor ?? null,
    limit: limit + 1,
  })
  const now = Date.now()
  return {
    contacts: rows
      .slice(0, limit)
      .map((row) =>
        contactSummary(
          row,
          row.outcome === null ? undefined : v.parse(outcomeSchema, row.outcome),
          row.approvalRequested === 1,
          now,
        ),
      ),
    nextCursor: rows.length > limit ? rows[limit - 1]?.id : undefined,
  }
}

function contactSummary(
  row: Pick<
    ContactRequest,
    'id' | 'targetAgentId' | 'requestId' | 'submissionId' | 'createdAt' | 'settledAt' | 'expiresAt'
  > & { state: string },
  outcome: ContactResult['outcome'] | undefined,
  approvalRequested: boolean,
  now: number,
) {
  const expired = row.expiresAt !== null && row.expiresAt <= now
  const reply = approvalRequested ? 'approval_requested' : 'answered'
  const status = expired ? 'expired' : outcome === 'succeeded' ? reply : (outcome ?? 'expired')
  return {
    contactId: row.id,
    agentId: row.targetAgentId,
    requestId: row.requestId,
    submissionId: row.submissionId,
    status: row.settledAt === null ? 'pending' : status,
    state: parseEnum(CONTACT_STATES, row.state, 'contact request state'),
    createdAt: row.createdAt,
    settledAt: row.settledAt,
    expiresAt: row.expiresAt,
    expired,
  }
}

export function contactView(row: ContactRequest, includeResult: boolean, now = Date.now()) {
  const { result } = row
  const summary = contactSummary(row, result?.outcome, result?.approvalRequested === true, now)
  if (!includeResult || summary.expired || !result) return summary
  const view = { ...summary, result, truncated: result.truncated }
  if (result.outcome === 'succeeded') {
    const answered = { ...view, answer: result.text }
    if (utf8ByteLength(JSON.stringify(answered)) <= TOOL_OUTPUT_BYTES) return answered
  }
  if (utf8ByteLength(JSON.stringify(view)) <= LARGE_TOOL_OUTPUT_BYTES) return view
  return {
    ...summary,
    result: { ...result, text: preview(result.text), truncated: true },
    truncated: true,
  }
}
