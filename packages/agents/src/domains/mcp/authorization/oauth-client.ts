import * as v from 'valibot'
import type { ManagementDb } from '../../registry/db.ts'
import { runBatch } from '../../../shared/reylo.ts'
import { uuidv7 } from '../../../shared/uuid.ts'
import { guardMcpRevision } from '../registration/catalog-db.ts'
import { mcpServer } from '../registration/catalog.ts'
import { mcpClientSchema } from './oauth-http.ts'
import { upsertMcpOAuthClientStatement } from './oauth-db.ts'
import { mcpClientSecretPayload, mcpSecretInsert } from './vault.ts'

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
