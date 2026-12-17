/** Local-only registration through the same credential operations as trusted RPC callers. @module */
import * as v from 'valibot'
import { managementDb } from '../control-plane/db.ts'
import { createAgentModels } from '../control-plane/models.ts'
import type { ManagementEnv } from '../control-plane/workflows/agents.service.ts'
import type { AgentEnv } from '../env.ts'
import { uuidv7 } from '../lib/uuid.ts'
import type { SeedResult } from '../protocol.ts'
import { credentialFingerprint } from './encryption.ts'
import { putCredential } from './management.service.ts'
import { apiKeyProviderIds } from './provider-catalog.ts'
import { findProviderCredential } from './vault.repository.ts'

const providers = new Set(apiKeyProviderIds())
const schema = v.record(
  v.pipe(
    v.string(),
    v.check((provider) => providers.has(provider), 'Unknown provider'),
  ),
  v.pipe(v.string(), v.minLength(8), v.maxLength(16384)),
)

/** Read keys from an authenticated local request, register them, then seed. */
export async function seedLocalCredentials(
  env: ManagementEnv & Pick<AgentEnv, 'CREDENTIAL_KEK_V1'>,
  request: Request,
  seed: () => Promise<SeedResult>,
) {
  let input: unknown
  try {
    input = await request.json()
  } catch {
    throw new TypeError('Invalid credential JSON')
  }
  const parsed = v.safeParse(schema, input)
  if (!parsed.success || !Object.keys(parsed.output).length)
    throw new TypeError('Expected a nonempty provider-to-key JSON object')
  const db = managementDb(env.MANAGEMENT_DB)
  const now = Date.now()
  const call = {
    db,
    env,
    now,
    models: createAgentModels(),
    source: 'operator' as const,
  }
  const credentials: Record<string, string> = {}
  for (const [provider, secret] of Object.entries(parsed.output)) {
    if (!secret) continue
    const fingerprint = await credentialFingerprint(secret, env.CREDENTIAL_KEK_V1)
    const current = await findProviderCredential(db, provider)
    // A rerun with the key the provider already uses keeps that credential; any other key, even one
    // the provider used before, becomes the provider's credential.
    credentials[provider] =
      current?.status === 'active' &&
      current.kind === 'api_key' &&
      current.fingerprint === fingerprint
        ? current.credentialId
        : (await putCredential(call, env, { requestId: `dev_${uuidv7(now)}`, provider, secret }))
            .credentialId
  }
  const seeded = await seed()
  return { seeded, credentials }
}
