/** Bounded OAuth discovery and endpoint-bound exchanges. No request is automatically retried.
 * Metadata is untrusted and never receives credentials.
 * @module
 */
import * as v from 'valibot'
import { oauthTokenExpiry } from '../../lib/oauth-token-expiry.ts'
import {
  MCP_INITIALIZE_PARAMS,
  MCP_REQUEST_HEADERS,
  closeMcpSession,
  mcpEndpoint,
  validMcpSessionId,
} from '../connection/transport.ts'
import { decodeUtf8, parseJson, readBody } from '../../tools/web/stream.ts'

const https = v.pipe(
  v.string(),
  v.check((value) => {
    try {
      mcpEndpoint(value)
      return true
    } catch {
      return false
    }
  }),
)
/** Validate a public HTTPS OAuth endpoint while retaining its query component. */
export function mcpOAuthEndpoint(value: string): string {
  const url = new URL(value)
  const address = new URL(value)
  address.search = ''
  mcpEndpoint(address.href)
  return url.href
}

const endpoint = v.pipe(
  v.string(),
  v.check((value) => {
    try {
      mcpOAuthEndpoint(value)
      return true
    } catch {
      return false
    }
  }),
)
const stringList = v.array(v.string())
const resourceSchema = v.looseObject({ resource: https, authorization_servers: v.array(https) })
const metadataSchema = v.looseObject({
  issuer: https,
  authorization_endpoint: endpoint,
  token_endpoint: endpoint,
  registration_endpoint: v.optional(endpoint),
  revocation_endpoint: v.optional(endpoint),
  code_challenge_methods_supported: stringList,
  response_types_supported: stringList,
  grant_types_supported: v.optional(stringList, ['authorization_code', 'implicit']),
  token_endpoint_auth_methods_supported: v.optional(stringList, ['client_secret_basic']),
  authorization_response_iss_parameter_supported: v.optional(v.boolean(), false),
  client_id_metadata_document_supported: v.optional(v.boolean(), false),
})

/** Immutable issuer endpoints presented to the operator before authorization. */
export type McpOAuthMetadata = v.InferOutput<typeof metadataSchema>

/** Reject missing configuration rather than constructing a callback from a request Host. */
export function mcpUiOrigin(value: string): string {
  const url = new URL(mcpEndpoint(value))
  if (url.pathname !== '/') throw new Error('mcp_ui_origin_invalid')
  return url.origin
}

/** CLI redirects are restricted to an exact IPv4 loopback listener and one callback path. */
export function mcpLoopbackRedirect(value: string): string {
  const url = new URL(value)
  if (
    url.protocol !== 'http:' ||
    url.hostname !== '127.0.0.1' ||
    !url.port ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/auth/mcp/callback' ||
    url.href !== value
  )
    throw new Error('mcp_loopback_redirect_invalid')
  return url.href
}

/** Fixed metadata contract for the future UI Worker's public static route. */
export function mcpClientDocument(origin: string) {
  const base = mcpUiOrigin(origin)
  return {
    client_id: `${base}/oauth/mcp-client.json`,
    client_name: 'Kodama',
    redirect_uris: [`${base}/auth/mcp/callback`],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none' as const,
  }
}

async function metadata(url: string, signal: AbortSignal): Promise<unknown> {
  signal.throwIfAborted()
  const response = await fetch(mcpOAuthEndpoint(url), {
    redirect: 'error',
    signal,
    headers: { Accept: 'application/json' },
  })
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => undefined)
    if (response.status === 404) return undefined
    throw new Error('mcp_auth_discovery_failed')
  }
  return parseJson(decodeUtf8(await readBody(response, 65_536, signal)))
}

// RFC 9110 challenges share one comma-delimited list; commas in quoted values are data.
// Read parameters from a single Bearer challenge, never from another scheme or its realm.
function bearerParameters(header: string) {
  const parameters = new Map<string, string>()
  let bearer = false
  for (const [, item] of header.matchAll(/((?:[^",]|"(?:[^"\\]|\\.)*")*)(?:,|$)/guy)) {
    let field = item?.trim()
    if (!field) continue
    if (!/^[^= \t]+[ \t]*=/u.test(field)) {
      if (bearer) break
      const scheme = /^Bearer(?:[ \t]+|$)/iu.exec(field)
      if (!scheme) continue
      bearer = true
      field = field.slice(scheme[0].length)
    }
    if (!bearer) continue
    const param =
      /^(scope|resource_metadata)[ \t]*=[ \t]*(?:"((?:[^"\\]|\\.)*)"|([!#$%&'*+.\-^_`|~\w]+))$/iu.exec(
        field,
      )
    const name = param?.[1]?.toLowerCase()
    if (!name) continue
    if (parameters.has(name)) throw new Error('mcp_auth_discovery_failed')
    parameters.set(name, param?.[2]?.replace(/\\(.)/gu, '$1') ?? param?.[3] ?? '')
  }
  return parameters
}

/** Discover resource and AS metadata with exact resource and issuer pinning. */
export async function discoverMcpOAuth(
  endpoint: string,
  selectedIssuer: string | undefined,
  signal: AbortSignal,
) {
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(10_000)])
  const resourceUrl = new URL(mcpEndpoint(endpoint))
  try {
    bounded.throwIfAborted()
    const challenge = await fetch(resourceUrl.href, {
      method: 'POST',
      redirect: 'error',
      signal: bounded,
      headers: MCP_REQUEST_HEADERS,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: MCP_INITIALIZE_PARAMS,
      }),
    })
    const header = challenge.headers.get('WWW-Authenticate')
    await challenge.body?.cancel().catch(() => undefined)
    const sessionId = challenge.headers.get('MCP-Session-Id')
    if (challenge.ok && validMcpSessionId(sessionId))
      await closeMcpSession(
        { endpoint: resourceUrl.href, sessionId },
        async () => undefined,
        bounded,
      )
    const parameters = bearerParameters(header ?? '')
    const hint = parameters.get('resource_metadata')
    const challengedScope =
      challenge.status === 401 || challenge.status === 403 ? parameters.get('scope') : undefined
    const paths = hint
      ? [mcpOAuthEndpoint(hint)]
      : [
          `${resourceUrl.origin}/.well-known/oauth-protected-resource${resourceUrl.pathname === '/' ? '' : resourceUrl.pathname}`,
          `${resourceUrl.origin}/.well-known/oauth-protected-resource`,
        ]
    let resource: v.InferOutput<typeof resourceSchema> | undefined
    for (const url of new Set(paths)) {
      const result = await metadata(url, bounded)
      if (result !== undefined) {
        resource = v.parse(resourceSchema, result)
        break
      }
    }
    if (!resource || resource.resource !== resourceUrl.href)
      throw new Error('mcp_resource_mismatch')
    const issuer =
      selectedIssuer ??
      (resource.authorization_servers.length === 1 ? resource.authorization_servers[0] : undefined)
    if (!issuer || !resource.authorization_servers.includes(issuer))
      throw new Error('mcp_issuer_selection_required')
    const base = new URL(issuer)
    const suffix = base.pathname === '/' ? '' : base.pathname
    const locations = [
      `${base.origin}/.well-known/oauth-authorization-server${suffix}`,
      `${base.origin}/.well-known/openid-configuration${suffix}`,
      `${issuer.replace(/\/$/u, '')}/.well-known/openid-configuration`,
    ]
    for (const url of new Set(locations)) {
      const result = await metadata(url, bounded)
      if (result === undefined) continue
      const server = v.parse(metadataSchema, result)
      if (server.issuer !== issuer) throw new Error('mcp_issuer_mismatch')
      if (
        !server.code_challenge_methods_supported.includes('S256') ||
        !server.response_types_supported.includes('code') ||
        !server.grant_types_supported.includes('authorization_code')
      )
        throw new Error('mcp_oauth_unsupported')
      return { resource: resource.resource, metadata: server, challengedScope }
    }
    throw new Error('mcp_auth_discovery_failed')
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('mcp_')) throw error
    throw new Error(bounded.aborted ? 'mcp_timeout' : 'mcp_auth_discovery_failed')
  }
}

/** An initial registration token must fit a single printable Bearer header value. */
export const mcpInitialTokenSchema = v.pipe(
  v.string(),
  v.maxLength(16_384),
  v.regex(/^[\x21-\x7e]+$/u),
)

/** Client secret bounds apply both at registration and when opening its vault envelope. */
export const mcpClientSecretSchema = v.pipe(v.string(), v.minLength(1), v.maxLength(16_384))

/** Validated issuer-bound client identity; client secrets are provided only by the vault. */
export const mcpClientSchema = v.strictObject({
  issuer: https,
  clientId: v.pipe(v.string(), v.minLength(1), v.maxLength(2_048)),
  method: v.picklist(['none', 'client_secret_basic', 'client_secret_post']),
  redirectUri: v.union([
    https,
    v.pipe(
      v.string(),
      v.check((value) => {
        try {
          mcpLoopbackRedirect(value)
          return true
        } catch {
          return false
        }
      }),
    ),
  ]),
  registration: v.picklist(['preregistered', 'metadata', 'dynamic']),
})
/** Client metadata carries no secrets. */
export type McpOAuthClient = v.InferOutput<typeof mcpClientSchema>

/** Prepare client authentication without placing secrets into a URL. */
export function mcpClientAuthentication(client: McpOAuthClient, secret?: string) {
  const headers = new Headers({
    'Content-Type': 'application/x-www-form-urlencoded',
    Accept: 'application/json',
  })
  const body = new URLSearchParams({ client_id: client.clientId })
  if (client.method !== 'none') {
    if (!secret) throw new Error('mcp_client_secret_required')
    if (client.method === 'client_secret_post') body.set('client_secret', secret)
    else {
      const encode = (value: string) => new URLSearchParams({ x: value }).toString().slice(2)
      headers.set('Authorization', `Basic ${btoa(`${encode(client.clientId)}:${encode(secret)}`)}`)
    }
  }
  return { headers, body }
}

/**
 * OAuth scope tokens. Spaces separate tokens; a leading, trailing, or repeated space is not one.
 */
export function oauthScopeTokens(scope: string): string[] {
  return scope.split(/\s+/u).filter((token) => token.length > 0)
}

/**
 * Whether `returned` names only scopes in `granted`.
 *
 * @remarks An omitted scope repeats the grant (RFC 6749 §5.1). A present scope is the list of
 * tokens actually issued, and only a token outside the grant is a change.
 */
export function oauthScopeWithinGrant(granted: string, returned: string | undefined): boolean {
  if (returned === undefined) return true
  const allowed = new Set(oauthScopeTokens(granted))
  return oauthScopeTokens(returned).every((token) => allowed.has(token))
}

const oauthScopeToken = /^[\x21\x23-\x5b\x5d-\x7e]+$/u

/**
 * Whether `scope` is RFC 6749 §3.3 scope-tokens separated by a single space.
 *
 * @remarks An empty token is invalid here. `oauthScopeTokens` drops empty tokens from a token
 * response; a challenge that contains one is not a scope list.
 */
export function validOAuthScopeList(scope: string): boolean {
  return scope.split(' ').every((token) => oauthScopeToken.test(token))
}

const tokenSchema = v.looseObject({
  access_token: v.pipe(v.string(), v.minLength(1), v.maxLength(16_384), v.regex(/^[\x21-\x7e]+$/u)),
  token_type: v.pipe(
    v.string(),
    v.check((value) => value.toLowerCase() === 'bearer'),
  ),
  refresh_token: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(16_384))),
  expires_in: v.optional(v.pipe(v.number(), v.finite(), v.minValue(1))),
  scope: v.optional(v.string()),
})

/** Exactly one token request; unknown outcomes must transition to reauthentication, not retry. */
export async function exchangeMcpToken(
  endpoint: string,
  client: McpOAuthClient,
  secret: string | undefined,
  fields: Record<string, string>,
  signal: AbortSignal,
  transactionExpiresAt?: number,
) {
  try {
    const { body, headers } = mcpClientAuthentication(client, secret)
    for (const [key, value] of Object.entries(fields)) body.set(key, value)
    signal.throwIfAborted()
    const startedAt = Date.now()
    if (transactionExpiresAt !== undefined && startedAt >= transactionExpiresAt)
      throw new Error('mcp_reauth_required')
    const response = await fetch(mcpOAuthEndpoint(endpoint), {
      method: 'POST',
      redirect: 'error',
      headers,
      body,
      signal,
    })
    const bytes = await readBody(response, 65_536, signal)
    if (response.status !== 200) {
      if (response.status === 400 || response.status === 401) throw new Error('mcp_reauth_required')
      throw new Error('mcp_auth_outcome_unknown')
    }
    const token = v.parse(tokenSchema, parseJson(decodeUtf8(bytes)))
    const expiresAt =
      token.expires_in === undefined ? null : oauthTokenExpiry(startedAt, token.expires_in)
    if (expiresAt === undefined) throw new Error('mcp_auth_outcome_unknown')
    return { ...token, expiresAt }
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('mcp_')) throw error
    throw new Error('mcp_auth_outcome_unknown')
  }
}

/** One explicit DCR operation. The caller persists its claim before issuing this request. */
export async function registerMcpOAuthClient(
  endpoint: string,
  origin: string,
  initialToken: string | undefined,
  registration: { grantTypes: readonly string[]; method: McpOAuthClient['method'] },
  signal: AbortSignal,
  loopbackRedirectUri?: string,
) {
  try {
    const document = loopbackRedirectUri
      ? {
          client_name: 'Kodama CLI',
          redirect_uris: [mcpLoopbackRedirect(loopbackRedirectUri)],
          response_types: ['code'],
        }
      : mcpClientDocument(origin)
    const headers = new Headers({ 'Content-Type': 'application/json', Accept: 'application/json' })
    if (initialToken) headers.set('Authorization', `Bearer ${initialToken}`)
    signal.throwIfAborted()
    const response = await fetch(mcpOAuthEndpoint(endpoint), {
      method: 'POST',
      redirect: 'error',
      signal,
      headers,
      body: JSON.stringify({
        client_name: document.client_name,
        application_type: loopbackRedirectUri ? 'native' : 'web',
        redirect_uris: document.redirect_uris,
        grant_types: registration.grantTypes,
        response_types: document.response_types,
        token_endpoint_auth_method: registration.method,
      }),
    })
    if (response.status !== 201) {
      await response.body?.cancel().catch(() => undefined)
      if (response.status === 401 || response.status === 403)
        return 'authorization_rejected' as const
      throw new Error('mcp_client_registration_failed')
    }
    const result = v.parse(
      v.looseObject({
        client_id: mcpClientSchema.entries.clientId,
        client_secret: v.optional(mcpClientSecretSchema),
        client_secret_expires_at: v.optional(
          v.pipe(
            v.number(),
            v.integer(),
            v.minValue(0),
            v.maxValue(Math.floor(Number.MAX_SAFE_INTEGER / 1_000)),
          ),
        ),
        token_endpoint_auth_method: v.optional(
          mcpClientSchema.entries.method,
          'client_secret_basic',
        ),
        redirect_uris: v.array(v.string()),
        grant_types: v.optional(v.pipe(stringList, v.includes('authorization_code'))),
        response_types: v.optional(v.pipe(stringList, v.includes('code'))),
      }),
      parseJson(decodeUtf8(await readBody(response, 65_536, signal))),
    )
    if (result.redirect_uris.length !== 1 || result.redirect_uris[0] !== document.redirect_uris[0])
      throw new Error('mcp_redirect_mismatch')
    if (
      (result.token_endpoint_auth_method === 'none') !== (result.client_secret === undefined) ||
      (result.client_secret !== undefined && result.client_secret_expires_at === undefined)
    )
      throw new Error('mcp_client_registration_failed')
    return result
  } catch {
    throw new Error('mcp_client_registration_failed')
  }
}
