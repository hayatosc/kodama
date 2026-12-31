import * as v from 'valibot'
import { auditStatement } from '../../control-plane/audit.service.ts'
import type { ManagementDb } from '../../control-plane/db.ts'
import {
  credentialFingerprint,
  decryptCredential,
  encryptCredential,
} from '../../credentials/encryption.ts'
import { runBatch } from '../../lib/reylo.ts'
import { uuidv7 } from '../../lib/uuid.ts'
import { guardMcpRevision } from '../registration/catalog.repository.ts'
import { mcpServer } from '../registration/catalog.service.ts'
import { presetClientSecret } from './preset-client.ts'
import { matchesMcpResource, mcpClientSchema, mcpClientSecretSchema } from './oauth-http.ts'
import {
  findMcpAgentGrant,
  findActiveMcpSecret,
  findMcpSecret,
  insertMcpCredentialStatement,
} from './vault.repository.ts'

export { eraseMcpSecretRow as eraseMcpSecret, eraseMcpSecretStatement } from './vault.repository.ts'

const token = v.pipe(v.string(), v.minLength(1), v.maxLength(16_384))
const binding = {
  serverId: v.string(),
  serverRevision: v.number(),
  endpoint: v.string(),
  access: v.pipe(token, v.regex(/^[\x21-\x7e]+$/u)),
  expiresAt: v.nullable(v.number()),
}
const mcpTokenSchema = v.variant('kind', [
  // Public access still needs a revocable endpoint-bound grant, never a synthetic token.
  v.strictObject({ kind: v.literal('mcp_bearer'), ...binding, access: v.nullable(binding.access) }),
  v.strictObject({
    kind: v.literal('mcp_oauth'),
    ...binding,
    refresh: v.optional(token),
    scope: v.string(),
    resource: v.string(),
    issuer: v.string(),
    tokenEndpoint: v.string(),
    revocationEndpoint: v.optional(v.string()),
    client: mcpClientSchema,
    clientSecretId: v.optional(v.string()),
  }),
])

export function mcpClientSecretPayload(
  client: v.InferOutput<typeof mcpClientSchema>,
  secret: string,
) {
  return JSON.stringify({ client, secret })
}

export function requireUnexpiredMcpClientSecret(expiresAt: number | null) {
  if (expiresAt !== null && expiresAt <= Date.now())
    throw new Error('mcp_client_registration_required')
}

export async function mcpClientSecret(
  db: ManagementDb,
  kek: string,
  serverId: string,
  binding: {
    endpoint: string
    tokenEndpoint: string
    clientSecretId?: string
    client: v.InferOutput<typeof mcpClientSchema>
  },
): Promise<string | undefined> {
  const { client, clientSecretId: credentialId } = binding
  if (client.registration === 'preset')
    return presetClientSecret(binding.endpoint, binding.tokenEndpoint, client)
  if (!credentialId) return undefined
  const stored = await mcpSecret(db, kek, serverId, credentialId)
  if (stored.row.kind !== 'mcp_client') throw new Error('mcp_auth_binding_invalid')
  const raw: unknown = JSON.parse(stored.secret)
  const value = v.parse(
    v.strictObject({ client: mcpClientSchema, secret: mcpClientSecretSchema }),
    raw,
  )
  if (
    value.client.issuer !== client.issuer ||
    value.client.clientId !== client.clientId ||
    value.client.redirectUri !== client.redirectUri ||
    value.client.method !== client.method
  )
    throw new Error('mcp_auth_binding_invalid')
  requireUnexpiredMcpClientSecret(stored.row.expiresAt)
  return value.secret
}

/** The credential that already holds this very secret, so that saving it again adds none. */
export async function savedMcpSecret(
  db: ManagementDb,
  kek: string,
  serverId: string,
  kind: 'mcp_bearer' | 'mcp_client',
  secret: string,
): Promise<string | undefined> {
  const fingerprint = await credentialFingerprint(secret, kek)
  return findActiveMcpSecret(db, { serverId, kind, fingerprint })
}

export async function mcpSecretInsert(
  db: ManagementDb,
  kek: string,
  serverId: string,
  kind: 'mcp_bearer' | 'mcp_oauth' | 'mcp_client' | 'mcp_transaction',
  secret: string,
  now: number,
  expiresAt: number | null = null,
) {
  if (!secret || new TextEncoder().encode(secret).length > 65_536)
    throw new Error('mcp_secret_invalid')
  const identity = {
    credentialId: uuidv7(now),
    purpose: 'mcp_server' as const,
    kind,
    provider: serverId,
    revision: 1,
  }
  const envelope = await encryptCredential(identity, secret, kek)
  return {
    credentialId: identity.credentialId,
    statement: insertMcpCredentialStatement(db, {
      credentialId: identity.credentialId,
      kind: identity.kind,
      provider: identity.provider,
      revision: identity.revision,
      ciphertext: envelope.ciphertext,
      iv: envelope.iv,
      wrappedDek: envelope.wrappedDek,
      wrapIv: envelope.wrapIv,
      fingerprint: await credentialFingerprint(secret, kek),
      createdAt: now,
      expiresAt,
    }),
  }
}

export async function mcpSecret(
  db: ManagementDb,
  kek: string,
  serverId: string,
  credentialId: string,
) {
  const row = await findMcpSecret(db, credentialId, serverId)
  if (
    !row ||
    row.status !== 'active' ||
    row.ciphertext === null ||
    row.iv === null ||
    row.wrappedDek === null ||
    row.wrapIv === null
  )
    throw new Error('mcp_auth_required')
  const secret = await decryptCredential(
    row,
    {
      ciphertext: row.ciphertext,
      iv: row.iv,
      wrappedDek: row.wrappedDek,
      wrapIv: row.wrapIv,
    },
    kek,
  )
  return { row, secret }
}

export async function mcpToken(
  db: ManagementDb,
  kek: string,
  serverId: string,
  credentialId: string,
) {
  const stored = await mcpSecret(db, kek, serverId, credentialId)
  const parsed = v.safeParse(
    mcpTokenSchema,
    (() => {
      try {
        const value: unknown = JSON.parse(stored.secret)
        return value
      } catch {
        return undefined
      }
    })(),
  )
  if (!parsed.success || parsed.output.kind !== stored.row.kind)
    throw new Error('mcp_auth_required')
  const server = await mcpServer(db, serverId)
  const value = parsed.output
  if (
    value.serverId !== serverId ||
    value.serverRevision !== server.revision ||
    value.endpoint !== server.endpoint ||
    (value.kind === 'mcp_oauth' &&
      (!matchesMcpResource(server.endpoint, value.resource) ||
        value.issuer !== value.client.issuer))
  )
    throw new Error('mcp_auth_binding_changed')
  return { row: stored.row, value, server }
}

export async function mcpAgentGrant(db: ManagementDb, agentId: string, credentialId: string) {
  const granted = await findMcpAgentGrant(db, agentId, credentialId)
  if (!granted) throw new Error('mcp_assignment_revoked')
}

export async function putMcpBearer(
  db: ManagementDb,
  kek: string,
  serverId: string,
  secret: string | null,
  now = Date.now(),
  expectedRevision?: number,
) {
  const server = await mcpServer(db, serverId, expectedRevision)
  const parsed = v.safeParse(mcpTokenSchema, {
    kind: 'mcp_bearer',
    serverId,
    serverRevision: server.revision,
    endpoint: server.endpoint,
    access: secret,
    expiresAt: null,
  })
  if (!parsed.success) throw new TypeError('mcp_secret_invalid')
  const payload = JSON.stringify(parsed.output)
  const saved = await savedMcpSecret(db, kek, serverId, 'mcp_bearer', payload)
  if (saved !== undefined)
    return { credentialId: saved, status: 'active' as const, expiryKnown: false }
  const insert = await mcpSecretInsert(db, kek, serverId, 'mcp_bearer', payload, now)
  await runBatch(db, [
    guardMcpRevision(db, server),
    insert.statement,
    auditStatement(db, {
      opId: `mcp.credential:${insert.credentialId}`,
      at: now,
      source: 'operator',
      action: 'mcp.credential.create',
      targetKind: 'system',
      targetId: serverId,
      detail: {
        credentialId: insert.credentialId,
        kind: secret === null ? 'mcp_public' : 'mcp_bearer',
        revision: server.revision,
      },
    }),
  ])
  return { credentialId: insert.credentialId, status: 'active' as const, expiryKnown: false }
}
