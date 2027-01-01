import type { ManagementDb } from '../../registry/db.ts'
import { parseEnum, prepareQuery, runChanges } from '../../../shared/reylo.ts'
import { queries } from './queries/index.ts'

const MCP_REQUEST_STATUSES = [
  'awaiting_endpoint',
  'registered_unverified',
  'awaiting_owner_auth',
  'ready_for_discovery',
  'discovered',
  'failed',
] as const

export interface McpRequestRow {
  requestId: string
  sourceAgentId: string
  conversationId: string
  entryId: number
  submissionId: string
  serverId: string | null
  serverRevision: number | null
  credentialId: string | null
  status: (typeof MCP_REQUEST_STATUSES)[number]
  name: string
  notifiedAt: number | null
  expiresAt: number
  createdAt: number
}

function parseMcpRequestRow(row: {
  requestId: string
  sourceAgentId: string
  conversationId: string
  entryId: number
  submissionId: string
  serverId: string | null
  serverRevision: number | null
  credentialId: string | null
  status: string
  name: string
  notifiedAt: number | null
  expiresAt: number
  createdAt: number
}): McpRequestRow {
  return {
    ...row,
    status: parseEnum(MCP_REQUEST_STATUSES, row.status, 'mcp request status'),
  }
}

export async function findMcpRequestById(
  db: ManagementDb,
  requestId: string,
): Promise<McpRequestRow | undefined> {
  const row = await queries.getMcpRequestById.run(db, { requestId })
  return row === null ? undefined : parseMcpRequestRow(row)
}

export async function findMcpRequestBySourceId(
  db: ManagementDb,
  requestId: string,
  agentId: string,
): Promise<McpRequestRow | undefined> {
  const row = await queries.getMcpRequestBySourceId.run(db, { requestId, agentId })
  return row === null ? undefined : parseMcpRequestRow(row)
}

export async function findMcpRequestLatestCreated(
  db: ManagementDb,
  sourceAgentId: string,
  conversationId: string,
  serverId: string | null,
): Promise<McpRequestRow | undefined> {
  const row = await queries.getMcpRequestLatestCreated.run(db, {
    sourceAgentId,
    conversationId,
    serverId,
  })
  return row === null ? undefined : parseMcpRequestRow(row)
}

export async function findMcpRequestLatestEntry(
  db: ManagementDb,
  sourceAgentId: string,
  conversationId: string,
  serverId: string | null,
): Promise<McpRequestRow | undefined> {
  const row = await queries.getMcpRequestLatestEntry.run(db, {
    sourceAgentId,
    conversationId,
    serverId,
  })
  return row === null ? undefined : parseMcpRequestRow(row)
}

export function insertMcpRequestStatement(
  db: ManagementDb,
  params: {
    requestId: string
    sourceAgentId: string
    conversationId: string
    entryId: number
    submissionId: string
    serverId: string | null
    serverRevision: number | null
    credentialId: string | null
    status: string
    name: string
    notifiedAt: number | null
    expiresAt: number
    createdAt: number
  },
): D1PreparedStatement {
  return prepareQuery(db, queries.insertMcpRequest, params)
}

export async function updateMcpRequestReady(
  db: ManagementDb,
  credentialId: string,
  requestId: string,
): Promise<boolean> {
  return (await runChanges(db, queries.updateMcpRequestReady, { credentialId, requestId })) > 0
}

export function discoverMcpRequestStatement(
  db: ManagementDb,
  params: {
    requestId: string
    credentialId: string
    serverId: string
    revision: number
    now: number
  },
): D1PreparedStatement {
  return prepareQuery(db, queries.updateMcpRequestDiscovered, params)
}

export function awaitMcpOwnerAuthStatement(
  db: ManagementDb,
  params: { requestId: string; serverId: string; revision: number; now: number },
): D1PreparedStatement {
  return prepareQuery(db, queries.updateMcpRequestAwaitingOwnerAuth, params)
}

export async function listTerminalMcpRequests(db: ManagementDb) {
  return queries.listTerminalMcpRequests.run(db)
}

export async function failInvalidMcpAttachment(db: ManagementDb, requestId: string) {
  return (await runChanges(db, queries.updateInvalidMcpAttachment, { requestId })) > 0
}

export async function markMcpDeliveryAttempt(db: ManagementDb, requestId: string, now: number) {
  await queries.updateMcpDeliveryAttempt.run(db, { requestId, now })
}

export async function failExpiredMcpRequests(db: ManagementDb, now: number): Promise<void> {
  await queries.updateFailExpiredMcpRequests.run(db, { now })
}

export async function listUnnotifiedMcpRequests(db: ManagementDb) {
  return queries.listUnnotifiedMcpRequests.run(db)
}

export async function markMcpRequestNotified(
  db: ManagementDb,
  requestId: string,
  now: number,
): Promise<void> {
  await queries.updateMarkMcpRequestNotified.run(db, { now, requestId })
}

export async function findMcpCompletedOauthForRequest(
  db: ManagementDb,
  params: { requestId: string; serverId: string; serverRevision: number; credentialId: string },
) {
  return (await queries.getMcpCompletedOauthForRequest.run(db, params)) ?? undefined
}

export async function findMcpProposal(db: ManagementDb, proposalId: string) {
  return (await queries.getMcpProposal.run(db, { proposalId })) ?? undefined
}

export async function insertMcpProposal(
  db: ManagementDb,
  params: {
    proposalId: string
    requestId: string
    sourceAgentId: string
    conversationId: string
    serverId: string
    serverRevision: number
    catalogDigest: string
    credentialId: string
    agentId: string
    toolIdsJson: string
    expiresAt: number
  },
): Promise<void> {
  await queries.insertMcpProposal.run(db, params)
}

export function commitMcpProposalStatement(
  db: ManagementDb,
  params: {
    operationId: string
    proposalId: string
    sourceAgentId: string
    conversationId: string
    createdAt: number
  },
): D1PreparedStatement {
  return prepareQuery(db, queries.insertCommitMcpProposal, params)
}

export async function findMcpIntent(db: ManagementDb, intentId: string) {
  return (await queries.getMcpIntent.run(db, { intentId })) ?? undefined
}

export async function insertMcpIntentIgnore(
  db: ManagementDb,
  params: {
    intentId: string
    sourceAgentId: string
    conversationId: string
    entryId: number
    submissionId: string
    createdAt: number
    expiresAt: number
    instructionJson: string
  },
): Promise<void> {
  await queries.insertMcpIntentIgnore.run(db, params)
}

export function commitMcpIntentStatement(
  db: ManagementDb,
  params: {
    operationId: string
    intentId: string
    sourceAgentId: string
    conversationId: string
    submissionId: string
    instructionJson: string
    now: number
    createdAt: number
  },
): D1PreparedStatement {
  return prepareQuery(db, queries.insertCommitMcpIntent, params)
}

export function consumeMcpIntentStatement(
  db: ManagementDb,
  intentId: string,
  now: number,
): D1PreparedStatement {
  return prepareQuery(db, queries.updateConsumeMcpIntent, { intentId, now })
}
