/**
 * Refresh a Pi subscription by calling that provider's own `oauth.refresh`. ChatGPT keeps the
 * dynamic-client refresh in `chatgpt-refresh.ts`. Token endpoints and third-party client ids stay inside
 * `@earendil-works/pi-ai`. Provider bodies are classified here and never rethrown.
 *
 * @module
 */
import type { OAuthAuth, OAuthCredential } from '@earendil-works/pi-ai'
import { googleAiUltraProvider } from '@earendil-works/pi-ai/providers/google-ai-ultra'
import { radiusProvider } from '@earendil-works/pi-ai/providers/radius'
import { createAgentModels } from '../model-catalog/models.ts'
import { isRecord } from '../../shared/record.ts'
import { REFRESH_REJECTED, refreshChatGPT } from './chatgpt-refresh.ts'
import { isOAuthProvider } from './provider-catalog.ts'

const REFRESH_MS = 15_000

function rejected(): Error {
  return new Error(REFRESH_REJECTED)
}

function transient(
  message = 'credential_unavailable: OAuth refresh temporarily unavailable',
): Error {
  return new Error(message)
}

function malformed(): Error {
  return new Error('credential_unavailable: invalid OAuth refresh response')
}

const PERMANENT_OAUTH_ERROR =
  /invalid_grant|unauthorized_client|invalid_client|invalid_refresh_token|access_denied|sign in again|reconnect/i

/** `(status 401)`, `status 401`, `status=401`, `HTTP 401`, `(401)`, `: 401`, or a leading `401 `. */
const HTTP_STATUS = /(?:\bstatus(?:=|\s+)|HTTP\s+|\(|:\s+|^)(\d{3})\b/

function httpStatus(error: unknown): number | undefined {
  if (!isRecord(error)) return undefined
  const status = error.status
  return typeof status === 'number' && Number.isInteger(status) ? status : undefined
}

function fromStatus(code: number): Error | undefined {
  if (code === 401 || code === 403) return rejected()
  if (code === 429 || code >= 500) return transient()
  if (code === 400) return malformed()
  return undefined
}

/** Map a Pi refresh failure onto Kodama's health categories without keeping the provider body. */
function classify(error: unknown): Error {
  if (error instanceof Error && error.message.startsWith('credential_')) return error
  if (
    isRecord(error) &&
    typeof error.oauthError === 'string' &&
    PERMANENT_OAUTH_ERROR.test(error.oauthError)
  )
    return rejected()
  const structured = httpStatus(error)
  if (structured !== undefined) {
    const decided = fromStatus(structured)
    if (decided) return decided
  }
  const message = error instanceof Error ? error.message : ''
  if (PERMANENT_OAUTH_ERROR.test(message)) return rejected()
  const parsed = HTTP_STATUS.exec(message)
  const fromMessage = fromStatus(parsed ? Number(parsed[1]) : 0)
  if (fromMessage) return fromMessage
  if (/invalid JSON|Invalid Copilot|invalid response/i.test(message)) return malformed()
  if (/fetch failed|network|timed out|Timeout|aborted|request failed/i.test(message))
    return transient('credential_unavailable: OAuth refresh request failed')
  return transient()
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

/** The installed Pi OAuth implementation for `provider`, with this credential's own client or gateway. */
async function oauthFor(provider: string, credential: OAuthCredential): Promise<OAuthAuth> {
  if (provider === 'google-ai-ultra') {
    const clientId = text(credential.clientId)
    const clientSecret = text(credential.clientSecret)
    if (!clientId || !clientSecret) throw rejected()
    const oauth = googleAiUltraProvider({ clientId, clientSecret }).auth.oauth
    if (!oauth) throw rejected()
    return oauth
  }
  if (provider === 'radius') {
    const gateway = text(credential.gateway)
    if (!gateway?.startsWith('https://')) throw rejected()
    const oauth = radiusProvider({ gateway }).auth.oauth
    if (!oauth) throw rejected()
    return oauth
  }
  const oauth = createAgentModels()
    .getProviders()
    .find((item) => item.id === provider)?.auth.oauth
  if (!oauth) throw new Error('credential_unavailable: unsupported OAuth provider')
  return oauth
}

/**
 * Refresh `credential` with Pi's refresh for that provider. OpenAI ChatGPT is unchanged.
 *
 * @throws {@link Error} `credential_refresh_rejected` when the grant is dead, or a retryable
 *   `credential_unavailable:` error otherwise.
 */
export async function refreshOAuth(
  provider: string,
  credential: OAuthCredential,
  now: () => number,
): Promise<OAuthCredential> {
  if (provider === 'openai') return refreshChatGPT(credential, now)
  if (!isOAuthProvider(provider))
    throw new Error('credential_unavailable: unsupported OAuth provider')
  const oauth = await oauthFor(provider, credential)
  let refreshed: OAuthCredential
  try {
    refreshed = await oauth.refresh(credential, AbortSignal.timeout(REFRESH_MS))
  } catch (error) {
    throw classify(error)
  }
  if (refreshed.type !== 'oauth' || refreshed.access.trim().length < 8) throw malformed()
  if (provider !== 'openrouter' && refreshed.refresh.trim().length < 8) throw malformed()
  return provider === 'openrouter' ? refreshed : { ...credential, ...refreshed, type: 'oauth' }
}
