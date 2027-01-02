import { startAuthorization } from '@modelcontextprotocol/client'
import * as v from 'valibot'
import { auditStatement } from '../../registry/audit.ts'
import type { ManagementDb } from '../../registry/db.ts'
import { runBatch } from '../../../shared/reylo.ts'
import { uuidv7 } from '../../../shared/uuid.ts'
import { guardMcpRevision, requireMcpTransition } from '../registration/catalog-db.ts'
import { mcpServer } from '../registration/catalog.ts'
import { presetClient } from './preset-client.ts'
import {
  discoverMcpOptions,
  mcpClientDocument,
  mcpClientSchema,
  mcpInitialTokenSchema,
  mcpLoopbackRedirect,
  registerMcpOAuthClient,
  validOAuthScopeList,
} from './oauth-http.ts'
import {
  deleteRegisteringMcpOAuthClient,
  findMcpOAuthClient,
  insertMcpOAuthClientRegistering,
  insertMcpOAuthTransactionStatement,
  markMcpOAuthClientFailed,
  updateMcpOAuthClientReadyStatement,
} from './oauth-db.ts'
import { digest, json, randomSecret } from './oauth-shared.ts'
import {
  mcpClientSecretPayload,
  mcpSecret,
  mcpSecretInsert,
  requireUnexpiredMcpClientSecret,
} from './vault.ts'

export async function startMcpOAuth(...args: Parameters<typeof prepareMcpOAuth>) {
  const result = await prepareMcpOAuth(...args)
  if (result.setup) {
    if (result.setup === 'client') throw new Error('mcp_client_registration_required')
    if (result.setup === 'issuer') throw new Error('mcp_issuer_selection_required')
    throw new Error('mcp_public_available')
  }
  return result
}

export async function prepareMcpOAuth(
  db: ManagementDb,
  kek: string,
  origin: string,
  serverId: string,
  browserNonce: string,
  selectedIssuer?: string,
  requestedScope?: string,
  initialTokenId?: string,
  now = Date.now(),
  requestId?: string,
  loopbackRedirectUri?: string,
  expectedRevision?: number,
) {
  if (
    browserNonce.length < 32 ||
    browserNonce.length > 256 ||
    (requestedScope !== undefined &&
      (requestedScope.length > 2_048 || /[\r\n]/u.test(requestedScope)))
  )
    throw new TypeError('mcp_auth_request_invalid')
  const server = await mcpServer(db, serverId, expectedRevision)
  const document = loopbackRedirectUri ? undefined : mcpClientDocument(origin)
  const redirectUri = loopbackRedirectUri
    ? mcpLoopbackRedirect(loopbackRedirectUri)
    : document?.redirect_uris[0]
  if (!redirectUri) throw new Error('mcp_ui_origin_invalid')
  const signal = AbortSignal.timeout(10_000)
  const discovered = await discoverMcpOptions(server.endpoint, selectedIssuer, signal)
  if (discovered.setup) return discovered
  const scope = requestedScope ?? discovered.challengedScope ?? ''
  if (
    requestedScope === undefined &&
    scope &&
    (scope.length > 2_048 || !validOAuthScopeList(scope))
  )
    throw new Error('mcp_auth_discovery_failed')
  const metadata = discovered.metadata
  const existing = await findMcpOAuthClient(db, serverId, metadata.issuer, redirectUri)
  const preset =
    !existing && document ? presetClient(server.endpoint, redirectUri, metadata) : undefined
  const methods = metadata.token_endpoint_auth_methods_supported
  let client: v.InferOutput<typeof mcpClientSchema>
  let clientSecretId: string | undefined
  let clientSecretExpiresAt = existing?.secretExpiresAt ?? null
  if (existing) {
    if (existing.status !== 'ready' || !existing.metadataJson)
      throw new Error('mcp_client_registration_required')
    client = v.parse(mcpClientSchema, json(existing.metadataJson))
    clientSecretId = existing.secretId ?? undefined
  } else if (preset) {
    client = preset
  } else if (
    document &&
    metadata.client_id_metadata_document_supported &&
    methods.includes(document.token_endpoint_auth_method)
  ) {
    client = {
      issuer: metadata.issuer,
      clientId: document.client_id,
      method: document.token_endpoint_auth_method,
      redirectUri,
      registration: 'metadata',
    }
  } else if (metadata.registration_endpoint) {
    const method = mcpClientSchema.entries.method.options.find(
      (method) => (!loopbackRedirectUri || method === 'none') && methods.includes(method),
    )
    if (!method) throw new Error('mcp_oauth_unsupported')
    const grantTypes = metadata.grant_types_supported.includes('refresh_token')
      ? ['authorization_code', 'refresh_token']
      : ['authorization_code']
    let initialToken: string | undefined
    if (initialTokenId) {
      const stored = await mcpSecret(db, kek, serverId, initialTokenId)
      if (stored.row.kind !== 'mcp_client') throw new Error('mcp_auth_binding_invalid')
      const initial = v.safeParse(
        v.strictObject({
          kind: v.literal('initial'),
          issuer: v.string(),
          endpoint: v.string(),
          secret: mcpInitialTokenSchema,
        }),
        json(stored.secret),
      )
      if (
        !initial.success ||
        initial.output.issuer !== metadata.issuer ||
        initial.output.endpoint !== metadata.registration_endpoint
      )
        throw new Error('mcp_auth_binding_invalid')
      initialToken = initial.output.secret
    }
    signal.throwIfAborted()
    const registrationId = uuidv7(now)
    await insertMcpOAuthClientRegistering(db, {
      revision: server.revision,
      registrationId,
      serverId,
      issuer: metadata.issuer,
      redirectUri,
      createdAt: now,
    })
    if (signal.aborted) {
      await deleteRegisteringMcpOAuthClient(db, registrationId)
      throw new Error('mcp_timeout')
    }
    const result = await registerMcpOAuthClient(
      metadata.registration_endpoint,
      origin,
      initialToken,
      { grantTypes, method },
      signal,
      loopbackRedirectUri,
    ).catch(async () => {
      await markMcpOAuthClientFailed(db, registrationId)
      throw new Error('mcp_client_registration_required')
    })
    if (result === 'authorization_rejected') {
      await deleteRegisteringMcpOAuthClient(db, registrationId)
      throw new Error('mcp_client_registration_required')
    }
    try {
      client = {
        issuer: metadata.issuer,
        clientId: result.client_id,
        method: result.token_endpoint_auth_method,
        redirectUri,
        registration: 'dynamic',
      }
      if (!methods.includes(client.method)) throw new Error('mcp_client_binding_invalid')
      clientSecretExpiresAt = result.client_secret_expires_at
        ? result.client_secret_expires_at * 1_000
        : null
      if (clientSecretExpiresAt !== null && !result.client_secret)
        throw new Error('mcp_client_binding_invalid')
      requireUnexpiredMcpClientSecret(clientSecretExpiresAt)
      const envelope = result.client_secret
        ? await mcpSecretInsert(
            db,
            kek,
            serverId,
            'mcp_client',
            mcpClientSecretPayload(client, result.client_secret),
            now,
            clientSecretExpiresAt,
          )
        : undefined
      clientSecretId = envelope?.credentialId
      const complete = updateMcpOAuthClientReadyStatement(db, {
        metadataJson: JSON.stringify(client),
        secretId: clientSecretId ?? null,
        registrationId,
      })
      await runBatch(db, [
        ...(envelope ? [envelope.statement] : []),
        ...requireMcpTransition(db, complete, `mcp.client.ready:${registrationId}`, now),
      ])
    } catch {
      if ((await markMcpOAuthClientFailed(db, registrationId)) !== 0)
        throw new Error('mcp_client_registration_required')
      const committed = await findMcpOAuthClient(db, serverId, metadata.issuer, redirectUri)
      if (
        committed?.registrationId !== registrationId ||
        committed.status !== 'ready' ||
        !committed.metadataJson
      )
        throw new Error('mcp_client_registration_required')
      client = v.parse(mcpClientSchema, json(committed.metadataJson))
      clientSecretId = committed.secretId ?? undefined
      clientSecretExpiresAt = committed.secretExpiresAt
    }
  } else {
    const method = mcpClientSchema.entries.method.options.find((value) => methods.includes(value))
    if (!method) throw new Error('mcp_oauth_unsupported')
    return { setup: 'client' as const, issuer: metadata.issuer, method, scope }
  }
  if (
    client.issuer !== metadata.issuer ||
    client.redirectUri !== redirectUri ||
    !methods.includes(client.method)
  )
    throw new Error('mcp_client_binding_invalid')
  const current = await mcpServer(db, serverId)
  if (current.revision !== server.revision) throw new Error('mcp_auth_binding_changed')
  const transactionId = uuidv7(now)
  const state = randomSecret()
  const { authorizationUrl: authorization, codeVerifier: verifier } = await startAuthorization(
    metadata.issuer,
    {
      metadata,
      clientInformation: { client_id: client.clientId },
      redirectUrl: redirectUri,
      skipOfflineAccessConsentPrompt: true,
      scope,
      state,
      resource: discovered.resource,
    },
  )
  if (!scope) {
    if (requestedScope === undefined) authorization.searchParams.delete('scope')
    else authorization.searchParams.set('scope', '')
  }
  const envelope = await mcpSecretInsert(
    db,
    kek,
    serverId,
    'mcp_transaction',
    verifier,
    now,
    now + 600_000,
  )
  const binding = {
    endpoint: server.endpoint,
    resource: discovered.resource,
    issuer: metadata.issuer,
    responseIssuerRequired: metadata.authorization_response_iss_parameter_supported,
    authorizationEndpoint: metadata.authorization_endpoint,
    tokenEndpoint: metadata.token_endpoint,
    revocationEndpoint: preset ? undefined : metadata.revocation_endpoint,
    scope,
    client,
    clientSecretId,
  }
  const stateDigest = await digest(state)
  const browserDigest = await digest(browserNonce)
  requireUnexpiredMcpClientSecret(clientSecretExpiresAt)
  await runBatch(db, [
    guardMcpRevision(db, server),
    envelope.statement,
    insertMcpOAuthTransactionStatement(db, {
      requestId: requestId ?? null,
      transactionId,
      serverId,
      serverRevision: server.revision,
      stateDigest,
      browserDigest,
      bindingJson: JSON.stringify(binding),
      verifierId: envelope.credentialId,
      expiresAt: now + 600_000,
      createdAt: now,
    }),
    auditStatement(db, {
      opId: `mcp.oauth.start:${transactionId}`,
      at: now,
      source: 'operator',
      action: 'mcp.oauth.start',
      targetKind: 'system',
      targetId: serverId,
      detail: { transactionId, revision: server.revision },
    }),
  ])
  return {
    transactionId,
    authorizationUrl: authorization.href,
    expiresAt: now + 600_000,
    consent: {
      serverId,
      resource: discovered.resource,
      issuer: metadata.issuer,
      clientId: client.clientId,
      scope,
      redirectUri,
    },
  }
}
