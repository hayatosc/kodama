import type { OAuthCredential } from '@earendil-works/pi-ai'
import { googleAiUltraProvider } from '@earendil-works/pi-ai/providers/google-ai-ultra'
import { radiusProvider } from '@earendil-works/pi-ai/providers/radius'
import { createAgentModels } from '../model-catalog/models.ts'
import type { StartInput } from './login-types.ts'

const RADIUS_DEFAULT_GATEWAY = 'https://radius.pi.dev'

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

/** Pi omits the operator's own client and gateway. Vault storage and refresh need them. */
export function withOperatorFields(
  input: StartInput,
  credential: OAuthCredential,
): OAuthCredential {
  if (input.provider === 'google-ai-ultra') {
    const clientId = text(input.clientId)
    const clientSecret = text(input.clientSecret)
    if (!clientId || !clientSecret) throw new Error('credential_login: missing_client')
    return { ...credential, clientId, clientSecret }
  }
  if (input.provider === 'radius') return { ...credential, gateway: radiusGateway(input) }
  return credential
}

function radiusGateway(input: StartInput): string {
  const gateway = text(input.gateway) ?? RADIUS_DEFAULT_GATEWAY
  let url: URL
  try {
    url = new URL(gateway)
  } catch {
    throw new Error('credential_login: invalid_url')
  }
  if (url.protocol !== 'https:') throw new Error('credential_login: invalid_url')
  return gateway
}

export async function oauthFor(input: StartInput) {
  if (input.provider === 'google-ai-ultra') {
    const clientId = text(input.clientId)
    const clientSecret = text(input.clientSecret)
    if (!clientId || !clientSecret) throw new Error('credential_login: missing_client')
    const oauth = googleAiUltraProvider({ clientId, clientSecret }).auth.oauth
    if (!oauth) throw new Error('credential_login: unsupported_provider')
    return oauth
  }
  if (input.provider === 'radius') {
    const oauth = radiusProvider({ gateway: radiusGateway(input) }).auth.oauth
    if (!oauth) throw new Error('credential_login: unsupported_provider')
    return oauth
  }
  const oauth = createAgentModels()
    .getProviders()
    .find((provider) => provider.id === input.provider)?.auth.oauth
  if (!oauth) throw new Error('credential_login: unsupported_provider')
  return oauth
}
