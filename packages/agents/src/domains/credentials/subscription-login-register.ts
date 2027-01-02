import type * as v from 'valibot'
import type { ManagementCall } from '../registry/call.ts'
import type { AgentEnv } from '../../env.ts'
import type { CredentialMetadata } from '../../protocol.ts'
import { putCredential } from './management.ts'
import { forgetSubscriptionLogin, recordSubscriptionClient } from './subscription-login-db.ts'
import type { keptSchema, PendingLogin } from './subscription-login-shared.ts'

export async function register(
  call: ManagementCall,
  env: Pick<AgentEnv, 'CREDENTIAL_KEK_V1'>,
  pending: PendingLogin,
  kept: v.InferOutput<typeof keptSchema>,
  expectedCredentialId: string | null | undefined,
): Promise<CredentialMetadata> {
  const registered = await putCredential(call, env, {
    provider: pending.provider,
    requestId: pending.requestId,
    kind: 'oauth_subscription',
    secret: kept.secret,
    expectedCredentialId,
  })
  try {
    await recordSubscriptionClient(call.db, {
      credentialId: registered.credentialId,
      clientId: kept.clientId,
    })
  } catch {
    console.error(`Recording the client of credential ${registered.credentialId} failed`)
  }
  try {
    await forgetSubscriptionLogin(call.db, pending.requestId)
  } catch {
    console.error(`Forgetting subscription login ${pending.requestId} failed`)
  }
  return registered
}
