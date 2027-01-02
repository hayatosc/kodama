import { afterEach, expect, it, vi } from 'vite-plus/test'
import {
  discoverMcpOAuth,
  discoverMcpOptions,
  exchangeMcpToken,
  matchesMcpResource,
  mcpClientAuthentication,
  registerMcpOAuthClient,
  mcpOAuthEndpoint,
  mcpUiOrigin,
} from './oauth-http.ts'

const issuer = 'https://identity.example.com/tenant'
const endpoint = 'https://mcp.example.com/service'
const origin = 'https://ui.example.com'
const metadata = {
  issuer,
  authorization_endpoint: `${issuer}/authorize`,
  token_endpoint: `${issuer}/token`,
  code_challenge_methods_supported: ['S256'],
  response_types_supported: ['code'],
}
afterEach(() => vi.unstubAllGlobals())

it('uses challenge metadata and OIDC fallback without leaking credentials or following redirects', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      new Response(null, {
        status: 401,
        headers: {
          'WWW-Authenticate':
            'Bearer resource_metadata="https://mcp.example.com/resource?tenant=one"',
        },
      }),
    )
    .mockResolvedValueOnce(Response.json({ resource: endpoint, authorization_servers: [issuer] }))
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(Response.json(metadata))
  vi.stubGlobal('fetch', fetcher)
  expect(await discoverMcpOAuth(endpoint, undefined, AbortSignal.timeout(5_000))).toEqual({
    resource: endpoint,
    metadata: {
      ...metadata,
      grant_types_supported: ['authorization_code', 'implicit'],
      authorization_response_iss_parameter_supported: false,
      token_endpoint_auth_methods_supported: ['client_secret_basic'],
      client_id_metadata_document_supported: false,
    },
  })
  expect(fetcher.mock.calls[1]?.[0]).toBe('https://mcp.example.com/resource?tenant=one')
  expect(fetcher.mock.calls[3]?.[0]).toBe(
    'https://identity.example.com/.well-known/openid-configuration/tenant',
  )
  for (const [, options] of fetcher.mock.calls) {
    expect(options?.redirect).toBe('error')
    expect(new Headers(options?.headers).has('Authorization')).toBe(false)
  }
})

it('uses the advertised origin as the resource without accepting sibling paths or hosts', () => {
  expect(matchesMcpResource(endpoint, 'https://mcp.example.com')).toBe(true)
  expect(matchesMcpResource(endpoint, 'https://mcp.example.com/other')).toBe(false)
  expect(matchesMcpResource(endpoint, 'https://other.example.com')).toBe(false)
})

it.each([undefined, 'read'])(
  'uses challenge scope %s before resource scopes and pins the Google issuer',
  async (scope) => {
    const google = 'https://accounts.google.com'
    vi.stubGlobal(
      'fetch',
      vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          new Response(null, {
            status: 401,
            headers: scope ? { 'WWW-Authenticate': `Bearer scope="${scope}"` } : {},
          }),
        )
        .mockResolvedValueOnce(
          Response.json({
            resource: endpoint,
            authorization_servers: [`${google}/`],
            scopes_supported: ['read', 'write'],
          }),
        )
        .mockResolvedValueOnce(Response.json({ ...metadata, issuer: google })),
    )
    await expect(
      discoverMcpOptions(endpoint, undefined, AbortSignal.timeout(5_000)),
    ).resolves.toMatchObject({
      metadata: { issuer: google },
      challengedScope: scope ?? 'read write',
    })
  },
)

it('discovers a public stateless server that no longer implements initialize', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(
      Response.json({
        jsonrpc: '2.0',
        id: 1,
        result: { supportedVersions: ['2026-07-28'], capabilities: { tools: {} } },
      }),
    )
    .mockImplementation(async () => new Response(null, { status: 404 }))
  vi.stubGlobal('fetch', fetcher)
  await expect(
    discoverMcpOptions(endpoint, undefined, AbortSignal.timeout(5_000)),
  ).resolves.toEqual({ setup: 'public' })
  expect(new Headers(fetcher.mock.calls[1]?.[1]?.headers).get('Mcp-Method')).toBe('server/discover')
})

it('offers public access and explicit issuer selection instead of choosing a provider', async () => {
  const issuers = [issuer, 'https://auth.example.com']
  vi.stubGlobal(
    'fetch',
    vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null))
      .mockResolvedValueOnce(Response.json({ resource: endpoint, authorization_servers: issuers })),
  )
  await expect(
    discoverMcpOptions(endpoint, undefined, AbortSignal.timeout(5_000)),
  ).resolves.toEqual({ setup: 'issuer', issuers, publicAvailable: true })
})

it.each(['https://github.com/login/oauth', 'https://mcp.slack.com', issuer])(
  'parses provider-specific scope separators for %s',
  async (provider) => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          Response.json({ access_token: 'test', token_type: 'bearer', scope: 'read,write' }),
        ),
    )
    const token = await exchangeMcpToken(
      metadata.token_endpoint,
      {
        issuer: provider,
        method: 'none',
        redirectUri: origin,
        registration: 'preregistered',
        clientId: 'client',
      },
      undefined,
      {},
      AbortSignal.timeout(5_000),
    )
    expect(token.scope).toBe(provider === issuer ? 'read,write' : 'read write')
  },
)

it.each(['resource', 'issuer'])('requires HTTP 200 for %s metadata', async (document) => {
  const resource = { resource: endpoint, authorization_servers: [issuer] }
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockResolvedValueOnce(Response.json(resource, { status: document === 'resource' ? 202 : 200 }))
    .mockResolvedValueOnce(Response.json(metadata, { status: 202 }))
  vi.stubGlobal('fetch', fetcher)
  await expect(discoverMcpOAuth(endpoint, undefined, AbortSignal.timeout(5_000))).rejects.toThrow(
    'mcp_auth_discovery_failed',
  )
  expect(fetcher).toHaveBeenCalledTimes(document === 'resource' ? 2 : 3)
})

it.each([
  { ...metadata, issuer: 'https://other.example.com/tenant' },
  { ...metadata, issuer: `${issuer}?tenant=one` },
  { ...metadata, code_challenge_methods_supported: ['plain'] },
])('rejects issuer substitution or missing S256 before authorization', async (server) => {
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ resource: endpoint, authorization_servers: [issuer] }))
      .mockResolvedValueOnce(Response.json(server)),
  )
  await expect(discoverMcpOAuth(endpoint, undefined, AbortSignal.timeout(5_000))).rejects.toThrow(
    /^mcp_/u,
  )
})

it.each([
  'http://identity.example.com/token?tenant=one',
  'https://127.0.0.1/token?tenant=one',
  'https://localhost/token?tenant=one',
  'https://user:secret@identity.example.com/token?tenant=one',
  'https://identity.example.com/token?tenant=one#fragment',
])('rejects unsafe OAuth endpoint %s even with a query', (url) => {
  expect(() => mcpOAuthEndpoint(url)).toThrow()
})

it('maps unset or invalid UI origin to mcp_ui_origin_invalid', () => {
  for (const invalid of ['', 'not-a-url', 'http://localhost:5173', 'https://ui.example.com/sub']) {
    expect(() => mcpUiOrigin(invalid)).toThrow('mcp_ui_origin_invalid')
  }
  expect(mcpUiOrigin('https://ui.example.com/')).toBe('https://ui.example.com')
})

it('encodes Basic client credentials and keeps POST secrets out of headers and URLs', () => {
  const client = {
    issuer,
    clientId: 'a:b',
    redirectUri: `${origin}/auth/mcp/callback`,
    registration: 'preregistered' as const,
  }
  const basic = mcpClientAuthentication({ ...client, method: 'client_secret_basic' }, 's e:c')
  expect(atob(basic.headers.get('Authorization')?.slice(6) ?? '')).toBe('a%3Ab:s+e%3Ac')
  expect(basic.body.has('client_secret')).toBe(false)
  const post = mcpClientAuthentication({ ...client, method: 'client_secret_post' }, 's e:c')
  expect(post.headers.has('Authorization')).toBe(false)
  expect(post.body.get('client_secret')).toBe('s e:c')
})

it('registers a native client with only the exact loopback redirect and no UI metadata', async () => {
  const redirectUri = 'http://127.0.0.1:49152/auth/mcp/callback'
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
    Response.json(
      {
        client_id: 'native',
        redirect_uris: [redirectUri],
        token_endpoint_auth_method: 'none',
      },
      { status: 201 },
    ),
  )
  vi.stubGlobal('fetch', fetcher)
  await registerMcpOAuthClient(
    `${issuer}/register?tenant=a%2Fb`,
    '',
    undefined,
    { grantTypes: ['authorization_code'], method: 'none' },
    AbortSignal.timeout(5_000),
    redirectUri,
  )
  expect(fetcher.mock.calls[0]?.[0]).toBe(`${issuer}/register?tenant=a%2Fb`)
  const body = fetcher.mock.calls[0]?.[1]?.body
  if (typeof body !== 'string') throw new Error('Expected JSON registration')
  expect(JSON.parse(body)).toEqual({
    client_name: 'Kodama CLI',
    application_type: 'native',
    redirect_uris: [redirectUri],
    grant_types: ['authorization_code'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  })
})

it('does not retry uncertain dynamic registration or accept another callback', async () => {
  const fetcher = vi.fn().mockResolvedValue(
    Response.json(
      {
        client_id: 'id',
        redirect_uris: ['https://other.example.com/callback'],
        token_endpoint_auth_method: 'none',
      },
      { status: 201 },
    ),
  )
  vi.stubGlobal('fetch', fetcher)
  await expect(
    registerMcpOAuthClient(
      `${issuer}/register`,
      origin,
      undefined,
      { grantTypes: ['authorization_code'], method: 'none' },
      AbortSignal.timeout(5_000),
    ),
  ).rejects.toThrow()
  expect(fetcher).toHaveBeenCalledTimes(1)
})
