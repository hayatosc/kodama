import type { AgentEnv } from '../../env.ts'
import { isRecord } from '../../shared/record.ts'
import type { CredentialMetadata, SubscriptionLoginStart } from '../../protocol.ts'
import { LOGIN_OBJECT_PREFIX } from '../../protocol/object-names.ts'
import { SEAL_INFO, seal } from './login-seal.ts'
import { isOAuthProvider } from './provider-catalog.ts'
import { DEVICE_CHECK, type PiLoginOptions, type SessionView } from './login-types.ts'

const SEAL_KIND = 'pi'

function session(env: Pick<AgentEnv, 'AGENTS'>, loginId: string) {
  return env.AGENTS.get(env.AGENTS.idFromName(`${LOGIN_OBJECT_PREFIX}${loginId}`))
}

function published(view: SessionView, login: string): SubscriptionLoginStart {
  return {
    provider: view.provider,
    mode: view.mode,
    authorizationUrl: view.authorizationUrl,
    ...(view.userCode ? { userCode: view.userCode } : {}),
    ...(view.prompt ? { prompt: view.prompt } : {}),
    ...(view.progress ? { progress: view.progress } : {}),
    login,
    expiresAt: view.expiresAt,
  }
}

/** Start Pi's login for `provider` and return the first prompt or device code. */
export async function beginPiSubscriptionLogin(
  env: Pick<AgentEnv, 'CREDENTIAL_KEK_V1' | 'AGENTS'>,
  provider: string,
  installId: string,
  options: PiLoginOptions,
): Promise<SubscriptionLoginStart> {
  if (!isOAuthProvider(provider) || provider === 'openai')
    throw new Error('credential_login: unsupported_provider')
  const requestId = crypto.randomUUID()
  const loginId = crypto.randomUUID()
  const view = await session(env, loginId).beginLogin({
    provider,
    requestId,
    installId,
    expectedCredentialId: options.expectedCredentialId ?? null,
    ...(options.clientId ? { clientId: options.clientId } : {}),
    ...(options.clientSecret ? { clientSecret: options.clientSecret } : {}),
    ...(options.gateway ? { gateway: options.gateway } : {}),
  })
  if (view.error) throw new Error(`credential_login: ${view.error}`)
  const login = await seal(
    JSON.stringify({ kind: SEAL_KIND, loginId }),
    SEAL_INFO,
    env.CREDENTIAL_KEK_V1,
  )
  return published(view, login)
}

export async function readPiLoginId(payload: unknown): Promise<string | undefined> {
  if (!isRecord(payload) || payload.kind !== SEAL_KIND || typeof payload.loginId !== 'string')
    return undefined
  return payload.loginId
}

/** Submit a prompt answer, or check a device login, and return the next step or the credential. */
export async function advancePiSubscriptionLogin(
  env: Pick<AgentEnv, 'CREDENTIAL_KEK_V1' | 'AGENTS'>,
  loginId: string,
  answer: string,
): Promise<CredentialMetadata | SubscriptionLoginStart> {
  const view = await session(env, loginId).submitLogin(answer)
  if (view.credential) return view.credential
  if (!view.prompt && view.mode !== 'device') throw new Error('credential_login: in_progress')
  if (!view.prompt && answer === DEVICE_CHECK) throw new Error('credential_login: pending')
  const login = await seal(
    JSON.stringify({ kind: SEAL_KIND, loginId }),
    SEAL_INFO,
    env.CREDENTIAL_KEK_V1,
  )
  return published(view, login)
}
