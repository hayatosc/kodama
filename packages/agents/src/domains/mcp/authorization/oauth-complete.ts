import { prepareAuthorizationCodeRequest } from '@modelcontextprotocol/client'
import * as v from 'valibot'
import { auditStatement } from '../../registry/audit.ts'
import type { ManagementDb } from '../../registry/db.ts'
import { errorText } from '../../../shared/errors.ts'
import { runBatch } from '../../../shared/reylo.ts'
import { requireMcpTransition } from '../registration/catalog-db.ts'
import { mcpServer } from '../registration/catalog.ts'
import {
  matchesMcpResource,
  exchangeMcpToken,
  mcpClientDocument,
  mcpLoopbackRedirect,
  oauthScopeWithinGrant,
} from './oauth-http.ts'
import {
  claimMcpOAuthTransaction,
  completeMcpOAuthTransactionStatement,
  failMcpOAuthTransactionStatement,
  findCompletedMcpOAuthResult,
  findPendingMcpOAuthTransaction,
} from './oauth-db.ts'
import { bindingSchema, digest, json } from './oauth-shared.ts'
import {
  eraseMcpSecret,
  eraseMcpSecretStatement,
  mcpClientSecret,
  mcpSecret,
  mcpSecretInsert,
} from './vault.ts'

export async function completeMcpOAuth(
  db: ManagementDb,
  kek: string,
  origin: string,
  input: {
    state: string
    browserNonce: string
    code?: string
    issuer?: string
    denied?: boolean
    loopbackRedirectUri?: string
  },
  now = Date.now(),
) {
  if (
    !input.state ||
    input.state.length > 256 ||
    input.browserNonce.length < 32 ||
    input.browserNonce.length > 256 ||
    (input.code !== undefined) === (input.denied === true) ||
    (input.code !== undefined && (!input.code || input.code.length > 8_192))
  )
    throw new Error('mcp_auth_callback_invalid')
  const stateDigest = await digest(input.state)
  const transaction = await findPendingMcpOAuthTransaction(
    db,
    stateDigest,
    await digest(input.browserNonce),
    now,
  )
  if (!transaction) throw new Error('mcp_auth_callback_invalid')
  const binding = v.parse(bindingSchema, json(transaction.bindingJson))
  const server = await mcpServer(db, transaction.serverId)
  const responseIssuerRequired = binding.responseIssuerRequired
  if (
    binding.client.redirectUri !==
      (input.loopbackRedirectUri
        ? mcpLoopbackRedirect(input.loopbackRedirectUri)
        : mcpClientDocument(origin).redirect_uris[0]) ||
    binding.client.issuer !== binding.issuer ||
    ((responseIssuerRequired || input.issuer !== undefined) && input.issuer !== binding.issuer) ||
    server.revision !== transaction.serverRevision ||
    server.endpoint !== binding.endpoint ||
    !matchesMcpResource(server.endpoint, binding.resource)
  )
    throw new Error(`mcp_auth_binding_changed:${transaction.transactionId}`)
  const claimedChanges = await claimMcpOAuthTransaction(
    db,
    transaction.transactionId,
    input.denied ? 'denied' : 'exchanging',
  )
  if (claimedChanges === 0)
    throw new Error(`mcp_auth_callback_consumed:${transaction.transactionId}`)
  if (input.code === undefined) {
    await eraseMcpSecret(db, transaction.verifierId, now)
    return {
      status: 'denied' as const,
      transactionId: transaction.transactionId,
      serverId: server.serverId,
    }
  }
  try {
    const verifier = await mcpSecret(db, kek, server.serverId, transaction.verifierId)
    if (verifier.row.kind !== 'mcp_transaction') throw new Error('mcp_auth_binding_invalid')
    const secret = await mcpClientSecret(db, kek, server.serverId, binding)
    const tokens = await exchangeMcpToken(
      binding.tokenEndpoint,
      binding.client,
      secret,
      {
        ...Object.fromEntries(
          prepareAuthorizationCodeRequest(input.code, verifier.secret, binding.client.redirectUri),
        ),
        resource: binding.resource,
      },
      AbortSignal.timeout(10_000),
      transaction.expiresAt,
    )
    const current = await mcpServer(db, server.serverId)
    if (current.revision !== transaction.serverRevision) throw new Error('mcp_auth_binding_changed')
    if (!oauthScopeWithinGrant(binding.scope, tokens.scope)) throw new Error('mcp_scope_changed')
    const issuedAt = Date.now()
    const { expiresAt } = tokens
    const envelope = await mcpSecretInsert(
      db,
      kek,
      server.serverId,
      'mcp_oauth',
      JSON.stringify({
        kind: 'mcp_oauth',
        serverId: server.serverId,
        serverRevision: transaction.serverRevision,
        endpoint: binding.endpoint,
        access: tokens.access_token,
        refresh: tokens.refresh_token,
        expiresAt,
        scope: tokens.scope ?? binding.scope,
        resource: binding.resource,
        issuer: binding.issuer,
        tokenEndpoint: binding.tokenEndpoint,
        revocationEndpoint: binding.revocationEndpoint,
        client: binding.client,
        clientSecretId: binding.clientSecretId,
      }),
      issuedAt,
      expiresAt,
    )
    await runBatch(db, [
      ...requireMcpTransition(
        db,
        completeMcpOAuthTransactionStatement(db, envelope.credentialId, transaction.transactionId),
        `mcp.oauth.complete:${transaction.transactionId}`,
        issuedAt,
      ),
      envelope.statement,
      eraseMcpSecretStatement(db, transaction.verifierId, issuedAt),
      auditStatement(db, {
        opId: `mcp.oauth.complete:${transaction.transactionId}`,
        at: issuedAt,
        source: 'operator',
        action: 'mcp.oauth.complete',
        targetKind: 'system',
        targetId: server.serverId,
        detail: { transactionId: transaction.transactionId, credentialId: envelope.credentialId },
      }),
    ])
    return {
      status: 'completed' as const,
      transactionId: transaction.transactionId,
      serverId: server.serverId,
      requestId: transaction.requestId,
      credentialId: envelope.credentialId,
      expiryKnown: expiresAt !== null,
    }
  } catch {
    const failedAt = Date.now()
    try {
      await runBatch(db, [
        ...requireMcpTransition(
          db,
          failMcpOAuthTransactionStatement(db, transaction.transactionId),
          `mcp.oauth.fail:${transaction.transactionId}`,
          failedAt,
        ),
        eraseMcpSecretStatement(db, transaction.verifierId, failedAt),
      ])
    } catch (error) {
      if (!/mcp_commit_authorized/u.test(errorText(error))) throw error
      const completed = await findCompletedMcpOAuthResult(db, transaction.transactionId)
      if (completed)
        return {
          status: 'completed' as const,
          transactionId: completed.transactionId,
          serverId: completed.serverId,
          requestId: completed.requestId,
          credentialId: completed.credentialId,
          expiryKnown: completed.expiresAt !== null,
        }
    }
    throw new Error(`mcp_reauth_required:${transaction.transactionId}`)
  }
}
