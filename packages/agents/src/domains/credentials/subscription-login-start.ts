import { base64url, randomValue, SEAL_INFO, seal } from './login-seal.ts'
import { beginPiSubscriptionLogin } from './login-client.ts'
import type { PiLoginOptions } from './login-types.ts'
import { installationId } from '../registry/settings.ts'
import type { ManagementCall } from '../registry/call.ts'
import type { AgentEnv } from '../../env.ts'
import type { SubscriptionLoginStart } from '../../protocol.ts'
import { subscriptionClient } from './subscription-login-db.ts'
import { findProviderCredential } from './vault-db.ts'
import {
  AUTHORIZE_URL,
  DYNAMIC_CLIENT,
  LOGIN_TTL_MS,
  REDIRECT_URI,
  RESOURCE,
  SCOPE,
  type PendingLogin,
} from './subscription-login-shared.ts'

export async function startSubscriptionLogin(
  call: ManagementCall,
  env: Pick<AgentEnv, 'CREDENTIAL_KEK_V1' | 'AGENTS'>,
  provider: string,
  options: PiLoginOptions = {},
): Promise<SubscriptionLoginStart> {
  if (provider !== 'openai') {
    const installId = await installationId(call.db, call.now)
    return beginPiSubscriptionLogin(env, provider, installId, options)
  }
  const installId = await installationId(call.db, call.now)
  const current = await findProviderCredential(call.db, provider)
  const clientId =
    current === undefined ? undefined : await subscriptionClient(call.db, current.credentialId)
  const verifier = randomValue()
  const challenge = base64url(
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))),
  )
  const pending: PendingLogin = {
    provider,
    requestId: `login-${crypto.randomUUID()}`,
    state: randomValue(),
    verifier,
    nonce: randomValue(),
    ...(clientId === undefined ? {} : { clientId }),
    expiresAt: call.now + LOGIN_TTL_MS,
  }
  const authorizationUrl = new URL(AUTHORIZE_URL)
  authorizationUrl.search = new URLSearchParams({
    ...(clientId === undefined
      ? { client_id: DYNAMIC_CLIENT, agent_name_hint: 'kodama' }
      : { client_id: clientId }),
    ext_agent_host_id: `urn:uuid:${installId.toLowerCase()}`,
    response_type: 'code',
    redirect_uri: REDIRECT_URI,
    resource: RESOURCE,
    scope: SCOPE,
    state: pending.state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    nonce: pending.nonce,
  }).toString()
  return {
    provider,
    mode: 'redirect',
    authorizationUrl: authorizationUrl.toString(),
    login: await seal(JSON.stringify(pending), SEAL_INFO, env.CREDENTIAL_KEK_V1),
    expiresAt: pending.expiresAt,
  }
}
