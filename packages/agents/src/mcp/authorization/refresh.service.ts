/**
 * Cross-object refresh fencing and local-first MCP disconnection service.
 * Expired refresh leases mean an unknown rotation outcome, never permission to replay.
 *
 * @module
 */
import * as v from 'valibot'
import { auditStatement } from '../../control-plane/audit.service.ts'
import type { ManagementDb } from '../../control-plane/db.ts'
import { credentialFingerprint, encryptCredential } from '../../credentials/encryption.ts'
import { releaseCredentialLease } from '../../credentials/vault.repository.ts'
import { errorText } from '../../lib/errors.ts'
import { runBatch } from '../../lib/reylo.ts'
import type { McpAuthorizationPurpose } from '../connection/transport.ts'
import { requireMcpTransition } from '../registration/catalog.repository.ts'
import { exchangeMcpToken, mcpClientAuthentication, oauthScopeWithinGrant } from './oauth-http.ts'
import {
  claimMcpCredentialLease,
  deleteCredentialGrantsByCredentialStatement,
  deleteMcpAssignmentsByCredentialStatement,
  eraseMcpSecretStatement,
  findMcpSecret,
  getMcpRevocableTokenStatement,
  markMcpAuthFailure,
  markMcpCredentialNeedsReauth,
  markMcpCredentialsStaleLease,
  saveMcpCredentialRefresh,
} from './vault.repository.ts'
import { mcpAgentGrant, mcpClientSecret, mcpToken } from './vault.service.ts'

async function waitForRefresh(signal: AbortSignal) {
  signal.throwIfAborted()
  await new Promise<void>((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer)
      reject(new Error('mcp_interrupted'))
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort)
      resolve()
    }, 25)
    signal.addEventListener('abort', abort, { once: true })
  })
  signal.throwIfAborted()
}

/** A failure that says nothing about the grant: not a known MCP refusal or a corrupt envelope. */
function transientFailure(error: unknown): boolean {
  return (
    error instanceof Error &&
    !error.message.startsWith('mcp_') &&
    !(error instanceof SyntaxError) &&
    !(error instanceof v.ValiError) &&
    !(error instanceof DOMException)
  )
}

/** Release a bearer only after live binding, grant, expiry, and refresh checks. */
export async function authorizeMcp(
  db: ManagementDb,
  kek: string,
  serverId: string,
  credentialId: string,
  endpoint: string,
  signal: AbortSignal,
  purpose: McpAuthorizationPurpose = 'request',
  agentId?: string,
): Promise<{ access: string; expiresAt: number | null; revision: number }> {
  signal.throwIfAborted()
  if (agentId) await mcpAgentGrant(db, agentId, credentialId)
  const stored = await mcpToken(db, kek, serverId, credentialId)
  if (endpoint !== stored.value.endpoint) throw new Error('mcp_auth_binding_changed')
  const { row, value } = stored
  const now = Date.now()
  const token = { access: value.access, expiresAt: value.expiresAt, revision: row.revision }
  if (purpose === 'cleanup') {
    if (row.leaseId || (value.expiresAt !== null && value.expiresAt <= now))
      throw new Error('mcp_unavailable')
    return token
  }
  if (row.leaseId) {
    if (row.leaseExpiresAt === null || row.leaseExpiresAt <= now) {
      await markMcpCredentialsStaleLease(db, credentialId, row.revision, row.leaseId)
      throw new Error('mcp_reauth_required')
    }
    await waitForRefresh(signal)
    return authorizeMcp(db, kek, serverId, credentialId, endpoint, signal, purpose, agentId)
  }
  const refreshWindow = value.kind === 'mcp_oauth' && value.refresh ? 30_000 : 0
  if (value.expiresAt === null || value.expiresAt > now + refreshWindow) return token
  if (value.kind !== 'mcp_oauth' || !value.refresh) {
    await markMcpAuthFailure(db, {
      reason: 'reauth_required',
      credentialId,
      serverId,
      revision: row.revision,
    })
    throw new Error('mcp_reauth_required')
  }
  const leaseId = crypto.randomUUID()
  const claimedChanges = await claimMcpCredentialLease(db, {
    leaseId,
    leaseExpiresAt: now + 30_000,
    credentialId,
    revision: row.revision,
  })
  if (claimedChanges === 0) {
    await waitForRefresh(signal)
    return authorizeMcp(db, kek, serverId, credentialId, endpoint, signal, purpose, agentId)
  }
  let current: Awaited<ReturnType<typeof mcpToken>>
  let exchangeStarted = false
  try {
    signal.throwIfAborted()
    const secret = await mcpClientSecret(db, kek, serverId, value.clientSecretId, value.client)
    signal.throwIfAborted()
    exchangeStarted = true
    const tokens = await exchangeMcpToken(
      value.tokenEndpoint,
      value.client,
      secret,
      { grant_type: 'refresh_token', refresh_token: value.refresh, resource: value.resource },
      AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    )
    if (!oauthScopeWithinGrant(value.scope, tokens.scope)) throw new Error('mcp_scope_required')
    const updated = {
      ...value,
      access: tokens.access_token,
      refresh: tokens.refresh_token ?? value.refresh,
      expiresAt: tokens.expiresAt,
      scope: tokens.scope ?? value.scope,
    }
    const plaintext = JSON.stringify(updated)
    const encrypted = await encryptCredential(
      { ...row, revision: row.revision + 1 },
      plaintext,
      kek,
    )
    const savedChanges = await saveMcpCredentialRefresh(db, {
      ciphertext: encrypted.ciphertext,
      iv: encrypted.iv,
      wrappedDek: encrypted.wrappedDek,
      wrapIv: encrypted.wrapIv,
      nextRevision: row.revision + 1,
      expiresAt: updated.expiresAt,
      fingerprint: await credentialFingerprint(plaintext, kek),
      credentialId,
      revision: row.revision,
      leaseId,
    })
    if (savedChanges === 0) throw new Error('mcp_reauth_required')
    // Reread the live grant and server binding after the external exchange, before sending anything.
    if (agentId) await mcpAgentGrant(db, agentId, credentialId)
    current = await mcpToken(db, kek, serverId, credentialId)
    signal.throwIfAborted()
  } catch (error) {
    if (!exchangeStarted && signal.aborted) {
      await releaseCredentialLease(db, credentialId, leaseId)
      signal.throwIfAborted()
    }
    // Nothing was sent, so a storage failure leaves the refresh token valid: retry, not reauth.
    if (!exchangeStarted && transientFailure(error)) {
      await releaseCredentialLease(db, credentialId, leaseId)
      throw new Error('mcp_unavailable')
    }
    if (error instanceof Error && error.message === 'mcp_assignment_revoked') throw error
    const reason =
      error instanceof Error && error.message === 'mcp_scope_required'
        ? 'scope_required'
        : error instanceof Error && error.message === 'mcp_auth_outcome_unknown'
          ? 'outcome_unknown'
          : 'reauth_required'
    await markMcpCredentialNeedsReauth(db, {
      reason,
      credentialId,
      revision: row.revision,
      leaseId,
    })
    throw new Error('mcp_reauth_required')
  }
  // Persistence can outlast a short access token. A later call can use the saved rotation.
  if (current.value.expiresAt !== null && current.value.expiresAt <= Date.now())
    throw new Error('mcp_unavailable')
  return {
    access: current.value.access,
    expiresAt: current.value.expiresAt,
    revision: current.row.revision,
  }
}

/** A failed resource request never triggers consent or replay; persist only its safe auth classification. */
export async function markMcpAuthenticationFailure(
  db: ManagementDb,
  serverId: string,
  credentialId: string,
  failure: string,
  revision: number,
) {
  if (failure !== 'mcp_auth_required' && failure !== 'mcp_scope_required') return
  await markMcpAuthFailure(db, {
    reason: failure === 'mcp_scope_required' ? 'scope_required' : 'reauth_required',
    credentialId,
    serverId,
    revision,
  })
}

/** Revoke locally first. External revocation is best-effort and cannot restore a local grant. */
export async function disconnectMcp(
  db: ManagementDb,
  kek: string,
  serverId: string,
  credentialId: string,
  now = Date.now(),
) {
  // A stale server revision still permits the operator to destroy the envelope.
  const row = await findMcpSecret(db, credentialId, serverId)
  if (!row || (row.kind !== 'mcp_bearer' && row.kind !== 'mcp_oauth'))
    throw new Error('mcp_credential_unavailable')
  if (row.status === 'revoked')
    return { status: 'revoked' as const, externalRevocation: 'unavailable' as const }
  let active: Awaited<ReturnType<typeof mcpToken>> | undefined
  try {
    active = await mcpToken(db, kek, serverId, credentialId)
  } catch {
    /* Local revocation must still proceed. */
  }
  const opId = `mcp.disconnect:${credentialId}:${row.revision}`
  let snapshotMatches: boolean
  try {
    const [snapshot] = await runBatch(db, [
      getMcpRevocableTokenStatement(db, credentialId, active?.row.revision ?? row.revision),
      ...requireMcpTransition(db, eraseMcpSecretStatement(db, credentialId, now), opId, now),
      deleteMcpAssignmentsByCredentialStatement(db, credentialId),
      deleteCredentialGrantsByCredentialStatement(db, credentialId),
      auditStatement(db, {
        opId,
        at: now,
        source: 'operator',
        action: 'mcp.disconnect',
        targetKind: 'system',
        targetId: serverId,
        detail: { credentialId },
      }),
    ])
    snapshotMatches = active?.row.leaseId === null && snapshot?.results.length === 1
  } catch (error) {
    if (!/mcp_commit_authorized/u.test(errorText(error))) throw error
    const current = await findMcpSecret(db, credentialId, serverId)
    if (current?.status !== 'revoked') throw error
    return { status: 'revoked' as const, externalRevocation: 'unavailable' as const }
  }
  let externalRevocation: 'unavailable' | 'succeeded' | 'failed' = 'unavailable'
  const value = snapshotMatches ? active?.value : undefined
  if (value?.kind === 'mcp_oauth' && value.revocationEndpoint) {
    try {
      const secret = await mcpClientSecret(db, kek, serverId, value.clientSecretId, value.client)
      const { body, headers } = mcpClientAuthentication(value.client, secret)
      body.set('token', value.refresh ?? value.access)
      body.set('token_type_hint', value.refresh ? 'refresh_token' : 'access_token')
      const response = await fetch(value.revocationEndpoint, {
        method: 'POST',
        redirect: 'error',
        headers,
        body,
        signal: AbortSignal.timeout(5_000),
      })
      externalRevocation = response.status === 200 ? 'succeeded' : 'failed'
      await response.body?.cancel().catch(() => undefined)
    } catch {
      externalRevocation = 'failed'
    }
  }
  return { status: 'revoked' as const, externalRevocation }
}
