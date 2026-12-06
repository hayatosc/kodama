/** Fake credentials registered into D1 for tests; never imported by production code. @module */
import { env } from 'cloudflare:workers'
import { managementDb } from '../control-plane/db.ts'
import { createAgentModels } from '../control-plane/models.ts'
import { putCredential } from '../credentials/management.service.ts'
import { createCredentialStore } from '../credentials/store.service.ts'

const db = managementDb(env.MANAGEMENT_DB)

/** A trusted operator call, independent of agent seeding or user provisioning. */
export function credentialCall() {
  return { db, env, models: createAgentModels(), now: Date.now(), source: 'operator' as const }
}

/**
 * Register each test provider's credential and return their IDs by provider. Stable fake keys
 * retain the auth headers expected by the mocked providers.
 */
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

/** Supply an isolated harness with the same D1 mechanism as an agent. */
export async function testCredentialStore(agentId: string) {
  await registerTestCredentials()
  return createCredentialStore(
    db,
    async () => agentId,
    () => env.CREDENTIAL_KEK_V1,
  ).store
}
