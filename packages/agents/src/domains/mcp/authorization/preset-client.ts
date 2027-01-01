import { env } from 'cloudflare:workers'
import type { McpPresetEnv } from '../../../env.ts'
import { findMcpPreset } from '../presets.ts'
import type { McpOAuthClient } from './oauth-http.ts'

function configuredApp(endpoint: string) {
  const oauth = findMcpPreset(endpoint)?.oauth
  if (!oauth) return undefined
  const bindings: Cloudflare.Env & McpPresetEnv = env
  const clientId = bindings[oauth.clientIdEnv]?.trim()
  const secret = bindings[oauth.clientSecretEnv]?.trim()
  return { oauth, clientId, secret }
}

export function presetClient(
  endpoint: string,
  redirectUri: string,
  metadata: {
    issuer: string
    authorization_endpoint: string
    token_endpoint: string
    token_endpoint_auth_methods_supported: string[]
  },
): McpOAuthClient | undefined {
  const app = configuredApp(endpoint)
  if (!app?.clientId || !app.secret) return undefined
  const { oauth, clientId } = app
  if (
    metadata.issuer !== oauth.issuer ||
    metadata.authorization_endpoint !== oauth.authorizationEndpoint ||
    metadata.token_endpoint !== oauth.tokenEndpoint
  )
    throw new Error('mcp_client_binding_invalid')
  const method = oauth.defaultMethods.find((value) =>
    metadata.token_endpoint_auth_methods_supported.includes(value),
  )
  if (!method) throw new Error('mcp_oauth_unsupported')
  return { issuer: oauth.issuer, clientId, method, redirectUri, registration: 'preset' }
}

export function presetClientSecret(
  endpoint: string,
  destination: string,
  client: McpOAuthClient,
): string {
  const app = configuredApp(endpoint)
  if (
    !app ||
    (app.clientId && app.clientId !== client.clientId) ||
    app.oauth.issuer !== client.issuer ||
    app.oauth.tokenEndpoint !== destination
  )
    throw new Error('mcp_client_binding_invalid')
  if (!app.clientId || !app.secret) throw new Error('mcp_unavailable')
  return app.secret
}
