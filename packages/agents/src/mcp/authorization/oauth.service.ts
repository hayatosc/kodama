import { prepareAuthorizationCodeRequest, startAuthorization } from '@modelcontextprotocol/client'
import * as v from 'valibot'
import { auditStatement } from '../../control-plane/audit.service.ts'
import type { ManagementDb } from '../../control-plane/db.ts'
import { errorText } from '../../lib/errors.ts'
import { runBatch } from '../../lib/reylo.ts'
import { uuidv7 } from '../../lib/uuid.ts'
import { guardMcpRevision, requireMcpTransition } from '../registration/catalog.repository.ts'
import { mcpServer } from '../registration/catalog.service.ts'
import { presetClient } from './preset-client.ts'
import {
  discoverMcpOptions,
  matchesMcpResource,
  exchangeMcpToken,
  mcpClientDocument,
  mcpClientSchema,
  mcpInitialTokenSchema,
  mcpLoopbackRedirect,
  oauthScopeWithinGrant,
  registerMcpOAuthClient,
  validOAuthScopeList,
} from './oauth-http.ts'
import {
  claimMcpOAuthTransaction,
  completeMcpOAuthTransactionStatement,
  deleteRegisteringMcpOAuthClient,
  failMcpOAuthTransactionStatement,
  findCompletedMcpOAuthResult,
  findMcpOAuthClient,
  findPendingMcpOAuthTransaction,
  insertMcpOAuthClientRegistering,
  insertMcpOAuthTransactionStatement,
  markMcpOAuthClientFailed,
  updateMcpOAuthClientReadyStatement,
  upsertMcpOAuthClientStatement,
} from './oauth.repository.ts'
import {
  eraseMcpSecret,
  eraseMcpSecretStatement,
  mcpClientSecret,
  mcpClientSecretPayload,
  mcpSecret,
  mcpSecretInsert,
  requireUnexpiredMcpClientSecret,
} from './vault.service.ts'

function randomSecret() {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/u, '')
}

async function digest(value: string) {
  return btoa(
    String.fromCharCode(
      ...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))),
    ),
  )
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/u, '')
}

const bindingSchema = v.strictObject({
  endpoint: v.string(),
  resource: v.string(),
  issuer: v.string(),
  responseIssuerRequired: v.boolean(),
  authorizationEndpoint: v.string(),
  tokenEndpoint: v.string(),
  revocationEndpoint: v.optional(v.string()),
  scope: v.string(),
  client: mcpClientSchema,
  clientSecretId: v.optional(v.string()),
})

function json(value: string): unknown {
  try {
    const parsed: unknown = JSON.parse(value)
    return parsed
  } catch {
    throw new Error('mcp_auth_binding_invalid')
  }
}

export async function configureMcpOAuthClient(
  db: ManagementDb,
  kek: string,
  serverId: string,
  clientValue: unknown,
  secret: string | undefined,
  now = Date.now(),
  expectedRevision?: number,
) {
  const server = await mcpServer(db, serverId, expectedRevision)
  const client = v.parse(mcpClientSchema, clientValue)
  if (client.registration !== 'preregistered' || (client.method !== 'none' && !secret))
    throw new TypeError('mcp_client_invalid')
  const registrationId = uuidv7(now)
  const envelope = secret
    ? await mcpSecretInsert(
        db,
        kek,
        serverId,
        'mcp_client',
        mcpClientSecretPayload(client, secret),
        now,
      )
    : undefined
  const insert = upsertMcpOAuthClientStatement(db, {
    registrationId,
    serverId,
    issuer: client.issuer,
    redirectUri: client.redirectUri,
    metadataJson: JSON.stringify(client),
    secretId: envelope?.credentialId ?? null,
    createdAt: now,
  })
  await runBatch(db, [
    guardMcpRevision(db, server),
    ...(envelope ? [envelope.statement] : []),
    insert,
  ])
  return { registrationId }
}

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
