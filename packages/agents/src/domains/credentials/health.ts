import type { ManagementDb } from '../registry/db.ts'
import { REFRESH_REJECTED } from './chatgpt-refresh.ts'
import type { CredentialRow, REFRESH_FAILURE_CATEGORIES } from './vault-db.ts'
import { prepareQuery, runBatch } from '../../shared/reylo.ts'
import { queries } from './queries/index.ts'
import { findCredentialById } from './vault-db.ts'

type FailureCategory = (typeof REFRESH_FAILURE_CATEGORIES)[number]

function category(error: unknown): FailureCategory {
  if (!(error instanceof Error)) return 'failed'
  if (error.message === REFRESH_REJECTED) return 'rejected'
  if (
    error.message === 'credential_unavailable: invalid OAuth refresh response' ||
    error.message === 'credential_unavailable: invalid credential payload' ||
    error.message === 'credential_unavailable: credential kind cannot change'
  )
    return 'malformed'
  if (
    error.message === 'credential_unavailable: OAuth refresh request failed' ||
    error.message === 'credential_unavailable: OAuth refresh temporarily unavailable'
  )
    return 'transient'
  return 'failed'
}

export async function recordRefreshFailure(
  db: ManagementDb,
  leased: CredentialRow,
  leaseId: string,
  at: number,
  error: unknown,
): Promise<CredentialRow | undefined> {
  const failure = category(error)
  return applyRefreshFailure(db, {
    opId: leaseId,
    at,
    action: failure === 'rejected' ? 'credential.needs_reauth' : 'credential.refresh.failed',
    detailJson: JSON.stringify({
      kind: leased.kind,
      provider: leased.provider,
      category: failure,
    }),
    needsReauth: failure === 'rejected' ? 1 : 0,
    category: failure,
    credentialId: leased.credentialId,
    leaseId,
    revision: leased.revision,
  })
}

export async function applyRefreshFailure(
  db: ManagementDb,
  params: {
    opId: string
    at: number
    action: string
    detailJson: string
    needsReauth: number
    category: string
    credentialId: string
    leaseId: string
    revision: number
  },
): Promise<CredentialRow | undefined> {
  const [, updatedResult] = await runBatch(db, [
    prepareQuery(db, queries.insertRefreshFailureAudit, {
      opId: params.opId,
      at: params.at,
      action: params.action,
      detailJson: params.detailJson,
      credentialId: params.credentialId,
      leaseId: params.leaseId,
      revision: params.revision,
      atBound: params.at,
    }),
    prepareQuery(db, queries.updateRefreshFailure, {
      needsReauth: params.needsReauth,
      at: params.at,
      category: params.category,
      credentialId: params.credentialId,
      leaseId: params.leaseId,
      revision: params.revision,
      atBound: params.at,
    }),
  ])
  if ((updatedResult?.meta.changes ?? 0) === 0) return undefined
  return findCredentialById(db, params.credentialId)
}

export function lastUsedStatement(
  db: ManagementDb,
  credentialId: string,
  at: number,
  agentId: string,
  after: number,
): D1PreparedStatement {
  return prepareQuery(db, queries.updateCredentialLastUsed, {
    at,
    atMax: at,
    credentialId,
    agentId,
    after,
  })
}
