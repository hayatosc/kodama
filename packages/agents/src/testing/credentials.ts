import { env } from 'cloudflare:workers'
import { managementDb } from '../control-plane/db.ts'
import { createAgentModels } from '../control-plane/models.ts'
import { putCredential } from '../credentials/management.service.ts'
import { createCredentialStore } from '../credentials/store.service.ts'

const db = managementDb(env.MANAGEMENT_DB)

export function credentialCall() {
  return { db, env, models: createAgentModels(), now: Date.now(), source: 'operator' as const }
}

export async function registerTestCredentials(): Promise<Record<string, string>> {
  const call = credentialCall()
  const ids: Record<string, string> = {}
  for (const [provider, secret] of [
    ['openai', 'test-key'],
    ['xai', 'xai-test-key'],
  ] as const) {
    const row = await putCredential(call, env, { requestId: `test-${provider}`, provider, secret })
    ids[provider] = row.credentialId
  }
  return ids
}

export async function registerTestSubscription(provider: string): Promise<void> {
  await putCredential(credentialCall(), env, {
    requestId: crypto.randomUUID(),
    kind: 'oauth_subscription',
    provider,
    secret: JSON.stringify({
      type: 'oauth',
      access: 'access-token',
      refresh: 'refresh-token',
      expires: Date.now() + 3_600_000,
    }),
  })
}

export async function testCredentialStore(agentId: string) {
  await registerTestCredentials()
  return createCredentialStore(
    db,
    async () => agentId,
    () => env.CREDENTIAL_KEK_V1,
  ).store
}
