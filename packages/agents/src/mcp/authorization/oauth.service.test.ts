import { withEnv } from 'cloudflare:workers'
import * as v from 'valibot'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { findAuditByOpId } from '../../control-plane/audit.repository.ts'
import { findCredentialById } from '../../credentials/vault.repository.ts'
import { parseCredential } from '../../credentials/vault.service.ts'
import { runBatch } from '../../lib/reylo.ts'
import { uuidv7 } from '../../lib/uuid.ts'
import { management } from '../../testing/management.ts'
import {
  getMcpOauthTransactionById,
  insertMcpOauthTransactionWithStatusStatement,
  listAuditByTarget,
  updateCredentialLease,
  updateMcpServerRevision,
} from '../../testing/test-db.repository.ts'
import type { McpAuthorization } from '../connection/transport.ts'
import {
  closeMcpSession,
  MCP_PROTOCOL,
  openMcpSession,
  callMcpTool,
} from '../connection/transport.ts'
import { registerMcpCatalog } from '../registration/catalog.service.ts'
import { mcpLoopbackRedirect } from './oauth-http.ts'
import * as oauthRepository from './oauth.repository.ts'
import * as vaultRepository from './vault.repository.ts'
import * as vaultService from './vault.service.ts'
import { completeMcpOAuth, startMcpOAuth } from './oauth.service.ts'
import {
  claimMcpOAuthTransaction,
  findMcpOAuthClient,
  listMcpOAuthTransactionsByServer,
} from './oauth.repository.ts'
import { manageMcpOAuth, recoverMcpOAuth } from './operations.service.ts'
import { listMcpServerCredentials } from './vault.repository.ts'
import { authorizeMcp, disconnectMcp, markMcpAuthenticationFailure } from './refresh.service.ts'
import { mcpSecretInsert, mcpToken, putMcpBearer } from './vault.service.ts'

const kek = btoa(String.fromCharCode(...new Uint8Array(32).fill(42)))
const origin = 'https://ui.example.com'
const issuer = 'https://auth.example.com/'
const browserNonce = 'browser-session-nonce-at-least-32-characters'
const tokenCalls = (calls: Parameters<typeof fetch>[]) =>
  calls.filter(([url]) =>
    (typeof url === 'string' ? url : url instanceof URL ? url.href : url.url).endsWith('/token'),
  )

async function setup(
  query = '',
  dynamicClient = false,
  registration: Record<string, unknown> = {},
  metadata: {
    authorization_response_iss_parameter_supported?: boolean
    client_id_metadata_document_supported?: boolean
    grant_types_supported?: string[]
    token_endpoint_auth_methods_supported?: string[]
  } = {},
  issuers = [issuer],
) {
  const now = Date.now()
  const server = await registerMcpCatalog(
    management,
    'OAuth fixture',
    `https://${uuidv7()}.example.com/mcp`,
    now,
  )
  const discovery = {
    token_endpoint_auth_methods_supported: dynamicClient
      ? ['client_secret_post', 'none']
      : ['none'],
    ...metadata,
  }
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input, options) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (url === server.endpoint)
      return new Response(null, {
        status: 401,
        headers: {
          'WWW-Authenticate': `Bearer resource_metadata="${new URL(server.endpoint).origin}/metadata"`,
        },
      })
    if (url.endsWith('/metadata'))
      return Response.json({ resource: server.endpoint, authorization_servers: issuers })
    const metadataIssuer = issuers.find(
      (id) => url === `${id}.well-known/oauth-authorization-server`,
    )
    if (metadataIssuer)
      return Response.json({
        issuer: metadataIssuer,
        authorization_endpoint: `${metadataIssuer}authorize${query}`,
        token_endpoint: `${metadataIssuer}token${query}`,
        revocation_endpoint: `${metadataIssuer}revoke${query}`,
        code_challenge_methods_supported: ['S256'],
        response_types_supported: ['code'],
        client_id_metadata_document_supported: !dynamicClient,
        ...discovery,
        registration_endpoint: dynamicClient ? `${issuer}register` : undefined,
      })
    if (url === `${issuer}register` && dynamicClient) {
      const grants = discovery.grant_types_supported ?? ['authorization_code', 'implicit']
      const methods = discovery.token_endpoint_auth_methods_supported ?? ['client_secret_basic']
      const body = typeof options?.body === 'string' ? JSON.parse(options.body) : undefined
      if (
        !Array.isArray(body?.grant_types) ||
        !body.grant_types.every((grant: string) => grants.includes(grant)) ||
        !methods.includes(body.token_endpoint_auth_method)
      )
        return Response.json({ error: 'invalid_client_metadata' }, { status: 400 })
      return Response.json(
        {
          client_id: 'registered-fixture',
          client_secret: 'fixture-client-secret',
          client_secret_expires_at: 0,
          redirect_uris: [`${origin}/auth/mcp/callback`],
          token_endpoint_auth_method: 'client_secret_post',
          ...registration,
        },
        { status: 201 },
      )
    }
    if (issuers.some((id) => url === `${id}token${query}`)) {
      expect(options?.redirect).toBe('error')
      return Response.json({
        access_token: 'access-fixture',
        refresh_token: 'refresh-fixture',
        token_type: 'Bearer',
        expires_in: 3600,
      })
    }
    if (url === `https://auth.example.com/revoke${query}`)
      return new Response(null, { status: 200 })
    throw new Error('Unexpected fixture URL')
  })
  vi.stubGlobal('fetch', fetcher)
  return { server, fetcher }
}

async function githubFixture(metadata: Record<string, unknown> = {}) {
  const endpoint = 'https://api.githubcopilot.com/mcp/'
  const resource = 'https://api.githubcopilot.com/.well-known/oauth-protected-resource/mcp/'
  const github = 'https://github.com/login/oauth'
  const server = await registerMcpCatalog(management, 'GitHub', endpoint, Date.now())
  const requests: Request[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (url, options) => {
      // Construct a real request: mocks alone accept redirect modes unsupported by the Worker.
      const request = new Request(url, options)
      requests.push(request)
      if (request.url === endpoint)
        return new Response(null, {
          status: 401,
          headers: {
            'WWW-Authenticate': `Bearer error="invalid_request", resource_metadata="${resource}"`,
          },
        })
      if (request.url === resource)
        return Response.json({ resource: endpoint, authorization_servers: [github] })
      if (request.url === 'https://github.com/.well-known/oauth-authorization-server/login/oauth')
        return Response.json({
          issuer: github,
          authorization_endpoint: `${github}/authorize`,
          token_endpoint: `${github}/access_token`,
          code_challenge_methods_supported: ['S256'],
          response_types_supported: ['code'],
          authorization_response_iss_parameter_supported: true,
          ...metadata,
        })
      if (request.url === `${github}/access_token`)
        return Response.json({
          access_token: 'access-fixture',
          token_type: 'bearer',
          refresh_token: 'refresh-fixture',
          expires_in: 10,
        })
      throw new Error('Unexpected discovery URL')
    }),
  )
  return { server, requests, github }
}

it('constructs GitHub discovery requests in workerd and reaches client registration', async () => {
  const { server, requests } = await githubFixture()
  await expect(
    startMcpOAuth(management, kek, origin, server.serverId, browserNonce),
  ).rejects.toThrow('mcp_client_registration_required')
  expect(requests.map((request) => request.redirect)).toEqual(['error', 'error', 'error'])
  await withEnv({ GITHUB_MCP_CLIENT_ID: 'test-id' }, async () => {
    await expect(
      manageMcpOAuth(management, kek, origin, {
        operation: 'prepare',
        serverId: server.serverId,
        browserNonce,
      }),
    ).resolves.toMatchObject({ setup: 'client' })
  })
})

it.each(['client_secret_basic', 'client_secret_post', 'default'])(
  'uses the GitHub preset with %s without storing the app secret',
  async (method) => {
    const { server, requests, github } = await githubFixture({
      token_endpoint_auth_methods_supported: method === 'default' ? undefined : [method],
    })
    const secret = crypto.randomUUID()
    await withEnv(
      { GITHUB_MCP_CLIENT_ID: 'test-id', GITHUB_MCP_CLIENT_SECRET: secret },
      async () => {
        const start = await startMcpOAuth(management, kek, origin, server.serverId, browserNonce)
        const url = new URL(start.authorizationUrl)
        expect(url.searchParams.get('client_id')).toBe('test-id')
        expect(JSON.stringify(start)).not.toContain(secret)
        expect(
          await findMcpOAuthClient(management, server.serverId, github, start.consent.redirectUri),
        ).toBeFalsy()
        const completed = await completeMcpOAuth(management, kek, origin, {
          state: url.searchParams.get('state') ?? '',
          browserNonce,
          code: 'code',
          issuer: github,
        })
        expect(completed.status).toBe('completed')
        const request = requests.at(-1)
        expect(request?.url).toBe(`${github}/access_token`)
        const body = new URLSearchParams(await request?.text())
        if (method !== 'client_secret_basic') expect(body.get('client_secret')).toBe(secret)
        else
          expect(request?.headers.get('Authorization')).toBe(`Basic ${btoa(`test-id:${secret}`)}`)
      },
    )
  },
)

it.each(['restore', 'replace'])(
  'keeps a GitHub grant through missing configuration until %s',
  async (action) => {
    const { server, requests, github } = await githubFixture()
    const app = { GITHUB_MCP_CLIENT_ID: 'test-id', GITHUB_MCP_CLIENT_SECRET: crypto.randomUUID() }
    const credentialId = await withEnv(app, async () => {
      const start = await startMcpOAuth(management, kek, origin, server.serverId, browserNonce)
      const completed = await completeMcpOAuth(management, kek, origin, {
        state: new URL(start.authorizationUrl).searchParams.get('state') ?? '',
        browserNonce,
        code: 'code',
        issuer: github,
      })
      if (completed.status !== 'completed') throw new Error('Fixture authorization failed')
      return completed.credentialId
    })
    if (typeof credentialId !== 'string') throw new Error('Missing credential ID')
    const refresh = () =>
      authorizeMcp(
        management,
        kek,
        server.serverId,
        credentialId,
        server.endpoint,
        AbortSignal.timeout(5000),
      )
    const count = requests.length
    for (const bindings of [
      { GITHUB_MCP_CLIENT_ID: app.GITHUB_MCP_CLIENT_ID },
      { GITHUB_MCP_CLIENT_SECRET: app.GITHUB_MCP_CLIENT_SECRET },
      { ...app, GITHUB_MCP_CLIENT_SECRET: ' ' },
      { ...app, GITHUB_MCP_CLIENT_ID: ' ' },
    ]) {
      await expect(withEnv(bindings, refresh)).rejects.toThrow('mcp_unavailable')
      expect(await findCredentialById(management, credentialId)).toMatchObject({
        status: 'active',
        leaseId: null,
        revision: 1,
      })
    }
    expect(requests).toHaveLength(count)
    if (action === 'restore') {
      await expect(withEnv(app, refresh)).resolves.toMatchObject({ revision: 2 })
    } else {
      await expect(withEnv({ ...app, GITHUB_MCP_CLIENT_ID: 'different' }, refresh)).rejects.toThrow(
        'mcp_reauth_required',
      )
      expect(await findCredentialById(management, credentialId)).toMatchObject({
        status: 'needs_reauth',
      })
      expect(requests).toHaveLength(count)
    }
  },
)

it('rejects a substituted GitHub token endpoint before preparing consent', async () => {
  const { server } = await githubFixture({ token_endpoint: 'https://github.com/other/token' })
  await withEnv(
    { GITHUB_MCP_CLIENT_ID: 'test-id', GITHUB_MCP_CLIENT_SECRET: crypto.randomUUID() },
    async () => {
      await expect(
        startMcpOAuth(management, kek, origin, server.serverId, browserNonce),
      ).rejects.toThrow('mcp_client_binding_invalid')
    },
  )
})

async function connectedFixture() {
  const { server, fetcher } = await setup()
  const start = await startMcpOAuth(management, kek, origin, server.serverId, browserNonce)
  const completed = await completeMcpOAuth(management, kek, origin, {
    state: new URL(start.authorizationUrl).searchParams.get('state') ?? '',
    browserNonce,
    code: 'code',
    issuer,
  })
  if (completed.status !== 'completed') throw new Error('Fixture authorization failed')
  return { server, fetcher, credentialId: completed.credentialId }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('MCP OAuth transactions', () => {
  it.each([
    { status: 200, id: 'probe-session', cleanup: true },
    { status: 200, id: 'x'.repeat(257), cleanup: false },
    { status: 200, id: 'invalid space', cleanup: false },
    { status: 401, id: 'untrusted', cleanup: false },
  ])(
    'only closes a successful probe with a valid session (status=$status, cleanup=$cleanup)',
    async ({ status, id, cleanup }) => {
      const { server, fetcher } = await setup()
      fetcher.mockResolvedValueOnce(
        new Response(null, {
          status,
          headers: {
            'MCP-Session-Id': id,
            'WWW-Authenticate': `Bearer resource_metadata="${new URL(server.endpoint).origin}/metadata"`,
          },
        }),
      )
      const deadline = new AbortController()
      const timeout = AbortSignal.timeout.bind(AbortSignal)
      vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) =>
        ms === 1_000 ? deadline.signal : timeout(ms),
      )
      if (cleanup)
        fetcher.mockImplementationOnce(async (_url, options) => {
          deadline.abort()
          options?.signal?.throwIfAborted()
          throw new Error('Unexpected live cleanup signal')
        })
      const started = await startMcpOAuth(management, kek, origin, server.serverId, browserNonce)
      expect(started.authorizationUrl).toBeTruthy()
      const deletes = fetcher.mock.calls.filter(([, options]) => options?.method === 'DELETE')
      expect(deletes).toHaveLength(cleanup ? 1 : 0)
      if (cleanup) {
        expect(deletes[0]?.[0]).toBe(server.endpoint)
        const options = deletes[0]?.[1]
        expect(options?.redirect).toBe('error')
        expect(options?.signal?.aborted).toBe(true)
        expect(new Headers(options?.headers).get('MCP-Session-Id')).toBe(id)
        expect(new Headers(options?.headers).has('Authorization')).toBe(false)
      }
    },
  )

  it.each([
    { override: undefined, grant: 'read write', scope: 'read write', accepted: true },
    { override: undefined, grant: 'read write admin', scope: 'read write', accepted: false },
    { override: 'read', grant: 'read', scope: 'read', accepted: true },
    { override: 'read', grant: 'write', scope: 'read', accepted: false },
    { override: '', grant: 'read', scope: '', accepted: false },
    { override: 'read', grant: ' read ', scope: 'read', accepted: true },
    { override: undefined, grant: 'read write ', scope: 'read write', accepted: true },
  ])(
    'binds and displays $scope (override: $override) before exchanging a $grant grant',
    async ({ override, grant, scope, accepted }) => {
      const { server, fetcher } = await setup()
      fetcher.mockImplementationOnce(async (input, options) => {
        if (options?.method !== 'POST') return new Response(null, { status: 405 })
        expect(input).toBe(server.endpoint)
        const headers = new Headers(options.headers)
        expect(headers.has('Authorization')).toBe(false)
        expect(headers.get('Content-Type')).toBe('application/json')
        expect(headers.get('Accept')).toBe('application/json, text/event-stream')
        expect(typeof options.body === 'string' && JSON.parse(options.body)).toEqual({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: MCP_PROTOCOL,
            capabilities: {},
            clientInfo: { name: 'kodama', version: '1' },
          },
        })
        return new Response(null, {
          status: 401,
          headers: {
            'WWW-Authenticate': `Basic realm="other, scope=admin", scope="admin", Bearer scope="read write", resource_metadata="${new URL(server.endpoint).origin}/metadata", Basic scope="later"`,
          },
        })
      })
      const started = await startMcpOAuth(
        management,
        kek,
        origin,
        server.serverId,
        browserNonce,
        undefined,
        override,
      )
      const authorization = new URL(started.authorizationUrl)
      expect(started.consent.scope).toBe(scope)
      expect(authorization.searchParams.get('scope')).toBe(scope)
      fetcher.mockResolvedValueOnce(
        Response.json({ access_token: 'access-fixture', token_type: 'Bearer', scope: grant }),
      )
      const completion = completeMcpOAuth(management, kek, origin, {
        state: authorization.searchParams.get('state') ?? '',
        browserNonce,
        code: 'code',
        issuer,
      })
      if (accepted) {
        const result = await completion
        if (result.status !== 'completed') throw new Error('Fixture authorization failed')
        const stored = await mcpToken(management, kek, server.serverId, result.credentialId)
        expect(stored.value).toMatchObject({ kind: 'mcp_oauth', scope: grant })
      } else {
        await expect(completion).rejects.toThrow('mcp_reauth_required')
        expect(await listMcpServerCredentials(management, server.serverId)).toEqual([])
      }
      expect(tokenCalls(fetcher.mock.calls)).toHaveLength(1)
    },
  )

  it.each(['read  write', 'x'.repeat(2_049)])(
    'rejects an invalid or oversized default scope before DCR',
    async (scope) => {
      const { server, fetcher } = await setup('', true)
      fetcher.mockResolvedValueOnce(
        new Response(null, {
          status: 401,
          headers: {
            'WWW-Authenticate': `Bearer resource_metadata="${new URL(server.endpoint).origin}/metadata", scope="${scope}"`,
          },
        }),
      )
      await expect(
        startMcpOAuth(management, kek, origin, server.serverId, browserNonce),
      ).rejects.toThrow('mcp_auth_discovery_failed')
      expect(fetcher.mock.calls.some(([url]) => url === `${issuer}register`)).toBe(false)
    },
  )

  it('leaves the callback pending unless it supplies exactly one outcome', async () => {
    const { server, fetcher } = await setup()
    const start = await startMcpOAuth(management, kek, origin, server.serverId, browserNonce)
    const callback = {
      operation: 'complete',
      state: new URL(start.authorizationUrl).searchParams.get('state') ?? '',
      browserNonce,
      issuer,
    }
    for (const outcome of [{}, { denied: false }, { code: 'code', denied: true }]) {
      await expect(
        manageMcpOAuth(management, kek, origin, { ...callback, ...outcome }),
      ).rejects.toThrow('mcp_auth_callback_invalid')
    }
    expect(tokenCalls(fetcher.mock.calls)).toHaveLength(0)
    await expect(
      manageMcpOAuth(management, kek, origin, { ...callback, code: 'code' }),
    ).resolves.toMatchObject({
      status: 'completed',
    })
    expect(tokenCalls(fetcher.mock.calls)).toHaveLength(1)
  })

  it.each([{ code: 'code' }, { denied: true }])(
    'cannot claim %j when the transaction expires after lookup',
    async (outcome) => {
      const { server, fetcher } = await setup()
      const started = await startMcpOAuth(management, kek, origin, server.serverId, browserNonce)
      const lookup = oauthRepository.findPendingMcpOAuthTransaction
      vi.spyOn(oauthRepository, 'findPendingMcpOAuthTransaction').mockImplementationOnce(
        async (...args) => {
          const row = await lookup(...args)
          vi.spyOn(Date, 'now').mockReturnValue(started.expiresAt)
          return row
        },
      )
      await expect(
        completeMcpOAuth(management, kek, origin, {
          state: new URL(started.authorizationUrl).searchParams.get('state') ?? '',
          browserNonce,
          issuer,
          ...outcome,
        }),
      ).rejects.toThrow('mcp_auth_callback_consumed')
      expect(await getMcpOauthTransactionById(management, started)).toMatchObject({
        status: 'pending',
        credentialId: null,
      })
      expect(tokenCalls(fetcher.mock.calls)).toHaveLength(0)
    },
  )

  it('cannot claim an expired transaction with a stale Worker clock', async () => {
    const { server } = await setup()
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() - 601_000)
    const started = await startMcpOAuth(management, kek, origin, server.serverId, browserNonce)
    expect(await claimMcpOAuthTransaction(management, started.transactionId, 'denied')).toBe(0)
  })

  it('does not dispatch a token request when client secret retrieval reaches the deadline', async () => {
    const { server, fetcher } = await setup('', true)
    const started = await startMcpOAuth(management, kek, origin, server.serverId, browserNonce)
    const readSecret = vaultService.mcpClientSecret
    vi.spyOn(vaultService, 'mcpClientSecret').mockImplementationOnce(async (...args) => {
      const secret = await readSecret(...args)
      vi.spyOn(Date, 'now').mockReturnValue(started.expiresAt)
      return secret
    })
    await expect(
      completeMcpOAuth(management, kek, origin, {
        state: new URL(started.authorizationUrl).searchParams.get('state') ?? '',
        browserNonce,
        code: 'code',
        issuer,
      }),
    ).rejects.toThrow('mcp_reauth_required')
    const row = await getMcpOauthTransactionById(management, started)
    if (!row) throw new Error('Missing transaction')
    expect(row).toMatchObject({ status: 'reauth_required', credentialId: null })
    expect(await findCredentialById(management, row.verifierId)).toMatchObject({ ciphertext: null })
    expect(tokenCalls(fetcher.mock.calls)).toHaveLength(0)
  })

  it('requires an advertised response issuer before claiming a code or denial', async () => {
    const { server, fetcher } = await setup(
      '',
      false,
      {},
      { authorization_response_iss_parameter_supported: true },
    )
    const start = await startMcpOAuth(management, kek, origin, server.serverId, browserNonce)
    const callback = {
      state: new URL(start.authorizationUrl).searchParams.get('state') ?? '',
      browserNonce,
    }
    for (const fields of [
      { code: 'code' },
      { denied: true },
      { code: 'code', issuer: `${issuer}other` },
    ]) {
      await expect(
        completeMcpOAuth(management, kek, origin, { ...callback, ...fields }),
      ).rejects.toThrow('mcp_auth_binding_changed')
    }
    expect(tokenCalls(fetcher.mock.calls)).toHaveLength(0)
    await expect(
      completeMcpOAuth(management, kek, origin, { ...callback, code: 'code', issuer }),
    ).resolves.toMatchObject({ status: 'completed' })
    expect(tokenCalls(fetcher.mock.calls)).toHaveLength(1)
  })

  it('binds the shared web callback to the selected issuer even without advertised iss support', async () => {
    const otherIssuer = 'https://other.example.com/'
    const { server, fetcher } = await setup('', false, {}, {}, [issuer, otherIssuer])
    const start = (selected: string) =>
      startMcpOAuth(management, kek, origin, server.serverId, browserNonce, selected)
    const first = await start(issuer)
    const second = await start(otherIssuer)
    for (const transaction of [first, second]) {
      expect(new URL(transaction.authorizationUrl).searchParams.get('redirect_uri')).toBe(
        `${origin}/auth/mcp/callback`,
      )
    }
    const callback = {
      state: new URL(second.authorizationUrl).searchParams.get('state') ?? '',
      browserNonce,
      code: 'code',
    }
    for (const fields of [{ issuer }, { issuer: otherIssuer.slice(0, -1) }]) {
      await expect(
        completeMcpOAuth(management, kek, origin, { ...callback, ...fields }),
      ).rejects.toThrow('mcp_auth_binding_changed')
    }
    expect(tokenCalls(fetcher.mock.calls)).toHaveLength(0)
    await expect(completeMcpOAuth(management, kek, origin, callback)).resolves.toMatchObject({
      status: 'completed',
    })
    expect(tokenCalls(fetcher.mock.calls).map(([url]) => url)).toEqual([`${otherIssuer}token`])
  })

  it.each(['?prompt=login', ''])(
    'preserves provider prompt with offline access: %s',
    async (query) => {
      const { server } = await setup(query)
      const started = await startMcpOAuth(
        management,
        kek,
        origin,
        server.serverId,
        browserNonce,
        undefined,
        'read offline_access',
      )
      const params = new URL(started.authorizationUrl).searchParams
      expect(params.getAll('prompt')).toEqual(query ? ['login'] : [])
      expect(params.get('scope')).toBe('read offline_access')
    },
  )

  it('retains endpoint routing queries through authorization, exchange and revocation', async () => {
    const query = '?tenant=a%2Fb&route=one&route=two&state=untrusted'
    const { server, fetcher } = await setup(query)
    const started = await startMcpOAuth(management, kek, origin, server.serverId, browserNonce)
    const authorization = new URL(started.authorizationUrl)
    expect(authorization.searchParams.get('tenant')).toBe('a/b')
    expect(authorization.searchParams.getAll('route')).toEqual(['one', 'two'])
    expect(authorization.searchParams.getAll('state')).toHaveLength(1)
    const state = authorization.searchParams.get('state') ?? ''
    expect(state).not.toBe('untrusted')
    const completed = await completeMcpOAuth(management, kek, origin, {
      state,
      browserNonce,
      code: 'code',
      issuer,
    })
    if (completed.status !== 'completed') throw new Error('Expected completion')
    expect(
      fetcher.mock.calls.some(([url]) => url === `https://auth.example.com/token${query}`),
    ).toBe(true)
    await disconnectMcp(management, kek, server.serverId, completed.credentialId)
    expect(
      fetcher.mock.calls.some(([url]) => url === `https://auth.example.com/revoke${query}`),
    ).toBe(true)
  })

  it('completes native PKCE into the existing vault without a UI origin and fences callback channels', async () => {
    const { server, fetcher } = await setup()
    const loopbackRedirectUri = 'http://127.0.0.1:49152/auth/mcp/callback'
    await manageMcpOAuth(management, kek, '', {
      operation: 'client-loopback',
      serverId: server.serverId,
      client: {
        issuer,
        clientId: 'native-fixture',
        method: 'none',
        redirectUri: loopbackRedirectUri,
        registration: 'preregistered',
      },
    })
    const started = await startMcpOAuth(
      management,
      kek,
      '',
      server.serverId,
      browserNonce,
      undefined,
      '',
      undefined,
      Date.now(),
      undefined,
      loopbackRedirectUri,
    )
    const authorization = new URL(started.authorizationUrl)
    expect(authorization.searchParams.get('code_challenge_method')).toBe('S256')
    expect(authorization.searchParams.get('redirect_uri')).toBe(loopbackRedirectUri)
    const state = authorization.searchParams.get('state') ?? ''
    await expect(
      completeMcpOAuth(management, kek, origin, {
        state,
        browserNonce,
        code: 'native-code',
      }),
    ).rejects.toThrow('mcp_auth_binding_changed')
    await expect(
      completeMcpOAuth(management, kek, '', {
        state,
        browserNonce,
        code: 'native-code',
        loopbackRedirectUri: 'http://127.0.0.1:49153/auth/mcp/callback',
      }),
    ).rejects.toThrow('mcp_auth_binding_changed')
    const completed = await completeMcpOAuth(management, kek, '', {
      state,
      browserNonce,
      code: 'native-code',
      loopbackRedirectUri,
    })
    if (completed.status !== 'completed') throw new Error('Expected completion')
    const stored = await mcpToken(management, kek, server.serverId, completed.credentialId)
    expect(stored.value.access).toBe('access-fixture')
    expect(JSON.stringify(completed)).not.toContain('access-fixture')
    const tokenBody = tokenCalls(fetcher.mock.calls)[0]?.[1]?.body
    expect(tokenBody instanceof URLSearchParams && tokenBody.get('redirect_uri')).toBe(
      loopbackRedirectUri,
    )
    await expect(
      completeMcpOAuth(management, kek, '', {
        state,
        browserNonce,
        code: 'native-code',
        loopbackRedirectUri,
      }),
    ).rejects.toThrow('mcp_auth_callback_invalid')
    expect(tokenCalls(fetcher.mock.calls)).toHaveLength(1)
  })

  it.each(['web', 'native'])(
    'registers a %s client with a code-only issuer',
    async (applicationType) => {
      const loopback =
        applicationType === 'native' ? 'http://127.0.0.1:49152/auth/mcp/callback' : undefined
      const redirectUri = loopback ?? `${origin}/auth/mcp/callback`
      const { server, fetcher } = await setup(
        '',
        true,
        { redirect_uris: [redirectUri] },
        { grant_types_supported: ['authorization_code'] },
      )
      const started = await startMcpOAuth(
        management,
        kek,
        loopback ? '' : origin,
        server.serverId,
        browserNonce,
        undefined,
        undefined,
        undefined,
        Date.now(),
        undefined,
        loopback,
      )
      expect(started.consent.redirectUri).toBe(redirectUri)
      const requests = fetcher.mock.calls.filter(([url]) => url === `${issuer}register`)
      expect(requests).toHaveLength(1)
      const body = requests[0]?.[1]?.body
      expect(typeof body === 'string' && JSON.parse(body)).toMatchObject({
        application_type: applicationType,
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code'],
      })
    },
  )

  it.each([
    { methods: undefined, selected: 'client_secret_basic', returned: undefined },
    {
      methods: ['client_secret_post', 'client_secret_basic'],
      selected: 'client_secret_basic',
      returned: 'client_secret_basic',
    },
    {
      methods: ['client_secret_post'],
      selected: 'client_secret_post',
      returned: 'client_secret_post',
      grants: ['authorization_code', 'refresh_token'],
    },
    { methods: ['client_secret_post', 'none'], selected: 'none', returned: 'none' },
  ])(
    'registers a web client using $selected for issuer methods $methods',
    async ({ methods, selected, returned, grants }) => {
      const { server, fetcher } = await setup(
        '',
        true,
        {
          token_endpoint_auth_method: returned,
          ...(returned === 'none'
            ? { client_secret: undefined, client_secret_expires_at: undefined }
            : {}),
        },
        {
          client_id_metadata_document_supported: selected !== 'none',
          token_endpoint_auth_methods_supported: methods,
          grant_types_supported: grants,
        },
      )
      const started = await startMcpOAuth(management, kek, origin, server.serverId, browserNonce)
      const requests = fetcher.mock.calls.filter(([url]) => url === `${issuer}register`)
      expect(requests).toHaveLength(1)
      const body = requests[0]?.[1]?.body
      expect(typeof body === 'string' && JSON.parse(body)).toMatchObject({
        grant_types: grants ?? ['authorization_code'],
        token_endpoint_auth_method: selected,
      })
      expect(
        await completeMcpOAuth(management, kek, origin, {
          state: new URL(started.authorizationUrl).searchParams.get('state') ?? '',
          browserNonce,
          code: 'code',
          issuer,
        }),
      ).toMatchObject({ status: 'completed' })
      const exchange = tokenCalls(fetcher.mock.calls)[0]?.[1]
      expect(new Headers(exchange?.headers).has('Authorization')).toBe(
        selected === 'client_secret_basic',
      )
      expect(exchange?.body instanceof URLSearchParams && exchange.body.has('client_secret')).toBe(
        selected === 'client_secret_post',
      )
    },
  )

  it('prefers a compatible metadata document over DCR but not over a preregistered client', async () => {
    const { server, fetcher } = await setup(
      '',
      true,
      {},
      { client_id_metadata_document_supported: true },
    )
    const start = () => startMcpOAuth(management, kek, origin, server.serverId, browserNonce)
    const { consent } = await start()
    expect(consent.clientId).toBe(`${origin}/oauth/mcp-client.json`)
    await manageMcpOAuth(management, kek, origin, {
      operation: 'client',
      serverId: server.serverId,
      client: {
        issuer,
        clientId: 'preregistered-fixture',
        method: 'none',
        redirectUri: consent.redirectUri,
        registration: 'preregistered',
      },
    })
    expect((await start()).consent.clientId).toBe('preregistered-fixture')
    expect(fetcher.mock.calls.filter(([url]) => url === `${issuer}register`)).toHaveLength(0)
  })

  it.each([
    { methods: ['private_key_jwt'], loopback: undefined, grants: undefined },
    {
      methods: ['client_secret_basic'],
      loopback: 'http://127.0.0.1:49152/auth/mcp/callback',
      grants: undefined,
    },
    { methods: ['none'], loopback: undefined, grants: ['implicit'] },
  ])(
    'refuses unsupported issuer methods or grants before the registration claim: %j',
    async ({ methods, loopback, grants }) => {
      const { server, fetcher } = await setup(
        '',
        true,
        {},
        {
          token_endpoint_auth_methods_supported: methods,
          grant_types_supported: grants,
        },
      )
      const claim = vi.spyOn(oauthRepository, 'insertMcpOAuthClientRegistering')
      await expect(
        startMcpOAuth(
          management,
          kek,
          origin,
          server.serverId,
          browserNonce,
          undefined,
          undefined,
          undefined,
          Date.now(),
          undefined,
          loopback,
        ),
      ).rejects.toThrow('mcp_oauth_unsupported')
      expect(claim).not.toHaveBeenCalled()
      expect(fetcher.mock.calls.some(([url]) => url === `${issuer}register`)).toBe(false)
      expect(await listMcpOAuthTransactionsByServer(management, server.serverId)).toEqual([])
    },
  )

  it('does not treat an omitted DCR response method as public', async () => {
    const { server } = await setup(
      '',
      true,
      {
        token_endpoint_auth_method: undefined,
        client_secret: undefined,
        client_secret_expires_at: undefined,
      },
      { token_endpoint_auth_methods_supported: ['none', 'client_secret_basic'] },
    )
    await expect(
      startMcpOAuth(management, kek, origin, server.serverId, browserNonce),
    ).rejects.toThrow('mcp_client_registration_required')
    expect(
      await findMcpOAuthClient(management, server.serverId, issuer, `${origin}/auth/mcp/callback`),
    ).toMatchObject({ status: 'reauth_required', metadataJson: null, secretId: null })
  })

  it.each([
    ['incompatible grant types', { grant_types: ['client_credentials'] }],
    ['incompatible response types', { response_types: ['token'] }],
    ['malformed grant types', { grant_types: 'authorization_code' }],
    ['missing secret expiry', { client_secret_expires_at: undefined }],
    ['negative secret expiry', { client_secret_expires_at: -1 }],
    ['fractional secret expiry', { client_secret_expires_at: 1.5 }],
    ['non-numeric secret expiry', { client_secret_expires_at: '0' }],
    ['unsafe millisecond expiry', { client_secret_expires_at: Number.MAX_SAFE_INTEGER }],
    ['already expired secret', { client_secret_expires_at: 1 }],
    ['oversized ID', { client_id: 'x'.repeat(2_049) }],
    ['missing secret', { client_secret: undefined }],
    ['empty secret', { client_secret: '' }],
    ['oversized secret', { client_secret: 'x'.repeat(16_385) }],
    ['secret for public client', { token_endpoint_auth_method: 'none' }],
    ['unadvertised method', { token_endpoint_auth_method: 'client_secret_basic' }],
  ] as const)(
    'rejects a dynamic client with %s before consent or persistence as ready',
    async (_case, registration) => {
      const { server, fetcher } = await setup('', true, registration)
      const start = () => startMcpOAuth(management, kek, origin, server.serverId, browserNonce)
      await expect(start()).rejects.toThrow(/^mcp_client_registration_required$/u)
      expect(
        await findMcpOAuthClient(
          management,
          server.serverId,
          issuer,
          `${origin}/auth/mcp/callback`,
        ),
      ).toMatchObject({ status: 'reauth_required', metadataJson: null, secretId: null })
      expect(await listMcpOAuthTransactionsByServer(management, server.serverId)).toEqual([])
      await expect(start()).rejects.toThrow(/^mcp_client_registration_required$/u)
      expect(fetcher.mock.calls.filter(([url]) => url === `${issuer}register`)).toHaveLength(1)
      expect(tokenCalls(fetcher.mock.calls)).toHaveLength(0)
    },
  )

  it.each(['before', 'after'] as const)(
    'keeps the DCR fence only for a deadline %s dispatch',
    async (phase) => {
      const { server, fetcher } = await setup('', true)
      const deadline = new AbortController()
      vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(deadline.signal)
      if (phase === 'before') {
        const insert = oauthRepository.insertMcpOAuthClientRegistering
        vi.spyOn(oauthRepository, 'insertMcpOAuthClientRegistering').mockImplementationOnce(
          async (...args) => {
            await insert(...args)
            deadline.abort()
          },
        )
      } else {
        const original = fetcher.getMockImplementation()
        if (!original) throw new Error('Missing fixture')
        fetcher.mockImplementation(async (url, options) => {
          if (url !== `${issuer}register`) return original(url, options)
          deadline.abort()
          throw new Error('Registration acknowledgement lost')
        })
      }
      const start = () => startMcpOAuth(management, kek, origin, server.serverId, browserNonce)
      await expect(start()).rejects.toThrow(
        phase === 'before' ? 'mcp_timeout' : 'mcp_client_registration_required',
      )
      const requests = () => fetcher.mock.calls.filter(([url]) => url === `${issuer}register`)
      expect(requests()).toHaveLength(phase === 'before' ? 0 : 1)
      if (phase === 'before')
        await expect(start()).resolves.toMatchObject({
          consent: { clientId: 'registered-fixture' },
        })
      else await expect(start()).rejects.toThrow('mcp_client_registration_required')
      expect(requests()).toHaveLength(1)
    },
  )

  it('honors client secret expiry before consent, code exchange and refresh until explicit replacement', async () => {
    const expiresAtSeconds = Math.floor(Date.now() / 1_000) + 60
    const expiresAt = expiresAtSeconds * 1_000
    const clock = vi.spyOn(Date, 'now').mockReturnValue(expiresAt - 1)
    const { server, fetcher } = await setup('', true, {
      client_secret_expires_at: expiresAtSeconds,
    })
    const start = () => startMcpOAuth(management, kek, origin, server.serverId, browserNonce)
    const complete = (authorizationUrl: string) =>
      completeMcpOAuth(management, kek, origin, {
        state: new URL(authorizationUrl).searchParams.get('state') ?? '',
        browserNonce,
        code: 'code',
        issuer,
      })
    const connected = await complete((await start()).authorizationUrl)
    if (connected.status !== 'completed') throw new Error('Expected completion')
    const pending = await start()
    const client = await findMcpOAuthClient(
      management,
      server.serverId,
      issuer,
      pending.consent.redirectUri,
    )
    if (!client?.secretId) throw new Error('Expected client secret envelope')
    expect(await findCredentialById(management, client.secretId)).toMatchObject({ expiresAt })
    clock.mockReturnValue(expiresAt)
    await expect(start()).rejects.toThrow('mcp_client_registration_required')
    expect(await listMcpOAuthTransactionsByServer(management, server.serverId)).toHaveLength(2)
    await expect(complete(pending.authorizationUrl)).rejects.toThrow('mcp_reauth_required')
    clock.mockReturnValue(expiresAt + 3_600_000)
    await expect(
      authorizeMcp(
        management,
        kek,
        server.serverId,
        connected.credentialId,
        server.endpoint,
        AbortSignal.timeout(5_000),
      ),
    ).rejects.toThrow('mcp_reauth_required')
    expect(tokenCalls(fetcher.mock.calls)).toHaveLength(1)
    await manageMcpOAuth(management, kek, origin, {
      operation: 'client',
      serverId: server.serverId,
      client: {
        issuer,
        clientId: 'replacement',
        method: 'none',
        redirectUri: pending.consent.redirectUri,
        registration: 'preregistered',
      },
    })
    expect((await start()).consent.clientId).toBe('replacement')
    expect(fetcher.mock.calls.filter(([url]) => url === `${issuer}register`)).toHaveLength(1)
  })

  it('treats explicit client_secret_expires_at=0 as no expiry', async () => {
    const { server } = await setup('', true, {
      client_secret_expires_at: 0,
      grant_types: ['authorization_code'],
      response_types: ['code'],
    })
    const start = () => startMcpOAuth(management, kek, origin, server.serverId, browserNonce)
    const { consent } = await start()
    const client = await findMcpOAuthClient(
      management,
      server.serverId,
      issuer,
      consent.redirectUri,
    )
    if (!client?.secretId) throw new Error('Expected client secret envelope')
    expect(await findCredentialById(management, client.secretId)).toMatchObject({ expiresAt: null })
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 86_400_000)
    const started = await start()
    expect(
      await completeMcpOAuth(management, kek, origin, {
        state: new URL(started.authorizationUrl).searchParams.get('state') ?? '',
        browserNonce,
        code: 'code',
        issuer,
      }),
    ).toMatchObject({ status: 'completed' })
  })

  it('permits omitted secret expiry when no secret was issued', async () => {
    const { server } = await setup('', true, {
      token_endpoint_auth_method: 'none',
      client_secret: undefined,
      client_secret_expires_at: undefined,
    })
    const { consent } = await startMcpOAuth(management, kek, origin, server.serverId, browserNonce)
    expect(
      await findMcpOAuthClient(management, server.serverId, issuer, consent.redirectUri),
    ).toMatchObject({ status: 'ready', secretId: null })
  })

  it('rejects invalid initial tokens at intake without echoing or storing them', async () => {
    const { server, fetcher } = await setup('', true)
    const insert = vi.spyOn(vaultRepository, 'insertMcpCredentialStatement')
    const intake = (secret: string) =>
      manageMcpOAuth(management, kek, origin, {
        operation: 'initial-token',
        serverId: server.serverId,
        issuer,
        registrationEndpoint: `${issuer}register`,
        secret,
      })
    for (const secret of ['fixture\n', '', 'a'.repeat(16_385)])
      await expect(intake(secret)).rejects.toThrow(/^mcp_auth_request_invalid$/u)
    expect(insert).not.toHaveBeenCalled()
    expect(fetcher).not.toHaveBeenCalled()
    await expect(intake('valid-fixture')).resolves.toEqual({ credentialId: expect.any(String) })
    expect(insert).toHaveBeenCalledTimes(1)
  })

  it('allows a corrected local initial token without replaying registration', async () => {
    const { server, fetcher } = await setup('', true)
    const initial = async (endpoint: string, secret: string) => {
      const envelope = await mcpSecretInsert(
        management,
        kek,
        server.serverId,
        'mcp_client',
        JSON.stringify({ kind: 'initial', issuer, endpoint, secret }),
        Date.now(),
      )
      await envelope.statement.run()
      return envelope.credentialId
    }
    const start = (id: string) =>
      startMcpOAuth(management, kek, origin, server.serverId, browserNonce, undefined, '', id)
    for (const id of [
      uuidv7(),
      await initial(`${issuer}other`, 'fixture'),
      await initial(`${issuer}register`, 'invalid\r\nheader'),
    ]) {
      await expect(start(id)).rejects.toThrow(/^mcp_auth_(?:required|binding_invalid)$/u)
      expect(
        await findMcpOAuthClient(
          management,
          server.serverId,
          issuer,
          `${origin}/auth/mcp/callback`,
        ),
      ).toBeUndefined()
      expect(fetcher.mock.calls.filter(([url]) => url === `${issuer}register`)).toHaveLength(0)
    }
    expect((await start(await initial(`${issuer}register`, 'fixture'))).consent.clientId).toBe(
      'registered-fixture',
    )
    const requests = fetcher.mock.calls.filter(([url]) => url === `${issuer}register`)
    expect(requests).toHaveLength(1)
    expect(new Headers(requests[0]?.[1]?.headers).get('Authorization')).toBe('Bearer fixture')
  })

  it.each([200, 202, 401, 403, 503])(
    'allows a fresh begin with a corrected initial token only after an authorization rejection (HTTP %i)',
    async (status) => {
      const { server, fetcher } = await setup('', true)
      const endpoint = `${issuer}register`
      const original = fetcher.getMockImplementation()
      if (!original) throw new Error('Missing fixture')
      fetcher.mockImplementation(async (url, options) => {
        if (
          url === endpoint &&
          new Headers(options?.headers).get('Authorization') !== 'Bearer corrected-fixture'
        ) {
          if (status < 300) return new Response((await original(url, options)).body, { status })
          return new Response('private fixture diagnostic', { status })
        }
        return original(url, options)
      })
      const begin = async (secret: string) => {
        const initial = await manageMcpOAuth(management, kek, origin, {
          operation: 'initial-token',
          serverId: server.serverId,
          issuer,
          registrationEndpoint: endpoint,
          secret,
        })
        if (!initial || typeof initial !== 'object' || !('credentialId' in initial))
          throw new Error('Missing initial token')
        return manageMcpOAuth(management, kek, origin, {
          operation: 'begin',
          serverId: server.serverId,
          browserNonce,
          initialTokenId: initial.credentialId,
        })
      }
      const requests = () => fetcher.mock.calls.filter(([url]) => url === endpoint)
      await expect(begin('rejected-fixture')).rejects.toThrow(/^mcp_client_registration_required$/u)
      expect(requests()).toHaveLength(1)
      expect(await listMcpOAuthTransactionsByServer(management, server.serverId)).toEqual([])
      const retry = () => begin('corrected-fixture')
      if (status !== 401 && status !== 403) {
        expect(
          await findMcpOAuthClient(
            management,
            server.serverId,
            issuer,
            `${origin}/auth/mcp/callback`,
          ),
        ).toMatchObject({ status: 'reauth_required', secretId: null, metadataJson: null })
        await expect(retry()).rejects.toThrow(/^mcp_client_registration_required$/u)
        expect(requests()).toHaveLength(1)
      } else {
        await expect(retry()).resolves.toMatchObject({
          consent: { clientId: 'registered-fixture' },
        })
        expect(requests()).toHaveLength(2)
      }
    },
  )

  it('uses the committed client and secret after a lost registration acknowledgement without replay', async () => {
    const { server, fetcher } = await setup('', true)
    const batch = management.batch.bind(management)
    // The first batch reserves the registration; lose the acknowledgement of the ready client.
    vi.spyOn(management, 'batch')
      .mockImplementationOnce(batch)
      .mockImplementationOnce(async (statements) => {
        await batch(statements)
        throw new Error('lost registration acknowledgement')
      })
    const start = () => startMcpOAuth(management, kek, origin, server.serverId, browserNonce)
    const started = await start()
    expect(started.consent.clientId).toBe('registered-fixture')
    const registration = await findMcpOAuthClient(
      management,
      server.serverId,
      issuer,
      `${origin}/auth/mcp/callback`,
    )
    expect(registration).toMatchObject({ status: 'ready', secretId: expect.any(String) })
    expect((await start()).consent).toEqual(started.consent)
    const completed = await completeMcpOAuth(management, kek, origin, {
      state: new URL(started.authorizationUrl).searchParams.get('state') ?? '',
      browserNonce,
      code: 'code',
      issuer,
    })
    expect(completed.status).toBe('completed')
    const form = tokenCalls(fetcher.mock.calls)[0]?.[1]?.body
    expect(form instanceof URLSearchParams && form.get('client_secret')).toBe(
      'fixture-client-secret',
    )
    expect(fetcher.mock.calls.filter(([url]) => url === `${issuer}register`)).toHaveLength(1)
  })

  it('does not use the UI metadata client for a native redirect', async () => {
    const { server } = await setup()
    await expect(
      startMcpOAuth(
        management,
        kek,
        '',
        server.serverId,
        browserNonce,
        undefined,
        '',
        undefined,
        Date.now(),
        undefined,
        'http://127.0.0.1:49152/auth/mcp/callback',
      ),
    ).rejects.toThrow('mcp_client_registration_required')
  })

  it.each([
    'http://localhost:49152/auth/mcp/callback',
    'http://0.0.0.0:49152/auth/mcp/callback',
    'https://127.0.0.1:49152/auth/mcp/callback',
    'http://127.0.0.1:49152/other',
    'http://127.0.0.1:49152/auth/mcp/callback?x=1',
    'http://user@127.0.0.1:49152/auth/mcp/callback',
    'http://2130706433:49152/auth/mcp/callback',
  ])('rejects noncanonical native redirect %s', (redirect) => {
    expect(() => mcpLoopbackRedirect(redirect)).toThrow()
  })
  const unusableTokenResponses = [
    { status: 200, expiresIn: 1e308 },
    { status: 201, expiresIn: 3600 },
    { status: 202, expiresIn: 3600 },
  ]

  it.each(unusableTokenResponses)(
    'does not persist or replay an exchange with HTTP $status and expires_in=$expiresIn',
    async ({ status, expiresIn }) => {
      const { server, fetcher } = await setup()
      const start = await startMcpOAuth(management, kek, origin, server.serverId, browserNonce)
      fetcher.mockResolvedValueOnce(
        Response.json(
          { access_token: 'unconfirmed-fixture', token_type: 'Bearer', expires_in: expiresIn },
          { status },
        ),
      )
      const callback = {
        state: new URL(start.authorizationUrl).searchParams.get('state') ?? '',
        browserNonce,
        code: 'code',
        issuer,
      }
      await expect(completeMcpOAuth(management, kek, origin, callback)).rejects.toThrow(
        'mcp_reauth_required',
      )
      await expect(completeMcpOAuth(management, kek, origin, callback)).rejects.toThrow(
        'mcp_auth_callback_invalid',
      )
      const row = await getMcpOauthTransactionById(management, start)
      if (!row) throw new Error('Missing transaction')
      expect(row).toMatchObject({ status: 'reauth_required', credentialId: null })
      expect(await findCredentialById(management, row.verifierId)).toMatchObject({
        ciphertext: null,
      })
      expect(await listMcpServerCredentials(management, server.serverId)).toEqual([])
      expect(tokenCalls(fetcher.mock.calls)).toHaveLength(1)
    },
  )

  it('keeps the grant when the refresh fails in storage before anything is sent', async () => {
    const { server, fetcher, credentialId } = await connectedFixture()
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3_600_000)
    vi.spyOn(vaultService, 'mcpClientSecret').mockRejectedValueOnce(
      new Error('D1_ERROR: Network connection lost.'),
    )
    const authorize = () =>
      authorizeMcp(
        management,
        kek,
        server.serverId,
        credentialId,
        server.endpoint,
        new AbortController().signal,
      )
    await expect(authorize()).rejects.toThrow('mcp_unavailable')
    expect(tokenCalls(fetcher.mock.calls)).toHaveLength(1)
    expect(await findCredentialById(management, credentialId)).toMatchObject({
      status: 'active',
      leaseId: null,
    })
    await expect(authorize()).resolves.toMatchObject({ revision: 2 })
  })

  it('still requires reauthentication when the stored client secret is unreadable', async () => {
    const { server, fetcher, credentialId } = await connectedFixture()
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3_600_000)
    vi.spyOn(vaultService, 'mcpClientSecret').mockRejectedValueOnce(
      new SyntaxError('Unexpected token'),
    )
    await expect(
      authorizeMcp(
        management,
        kek,
        server.serverId,
        credentialId,
        server.endpoint,
        new AbortController().signal,
      ),
    ).rejects.toThrow('mcp_reauth_required')
    expect(tokenCalls(fetcher.mock.calls)).toHaveLength(1)
    expect(await findCredentialById(management, credentialId)).toMatchObject({
      status: 'needs_reauth',
    })
  })

  it.each(unusableTokenResponses)(
    'does not save or replay a refresh with HTTP $status and expires_in=$expiresIn',
    async ({ status, expiresIn }) => {
      const { server, fetcher, credentialId } = await connectedFixture()
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3_600_000)
      fetcher.mockResolvedValueOnce(
        Response.json(
          { access_token: 'unconfirmed-fixture', token_type: 'Bearer', expires_in: expiresIn },
          { status },
        ),
      )
      const authorize = () =>
        authorizeMcp(
          management,
          kek,
          server.serverId,
          credentialId,
          server.endpoint,
          new AbortController().signal,
        )
      await expect(authorize()).rejects.toThrow('mcp_reauth_required')
      expect(await findCredentialById(management, credentialId)).toMatchObject({
        status: 'needs_reauth',
        mcpAuthState: 'outcome_unknown',
        revision: 1,
      })
      await expect(authorize()).rejects.toThrow()
      expect(tokenCalls(fetcher.mock.calls)).toHaveLength(2)
    },
  )

  it.each(['response body', 'persistence'])(
    'keeps a committed rotation but does not send an access token expired during %s',
    async (delay) => {
      const { server, fetcher, credentialId } = await connectedFixture()
      const now = Date.now() + 3_600_000
      const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
      if (delay === 'persistence') {
        const save = vaultRepository.saveMcpCredentialRefresh
        vi.spyOn(vaultRepository, 'saveMcpCredentialRefresh').mockImplementationOnce(
          async (...args) => {
            const changes = await save(...args)
            clock.mockReturnValue(now + 1000)
            return changes
          },
        )
      }
      fetcher.mockClear().mockImplementationOnce(
        async () =>
          new Response(
            new ReadableStream({
              pull(controller) {
                if (delay === 'response body') clock.mockReturnValue(now + 2000)
                controller.enqueue(
                  new TextEncoder().encode(
                    JSON.stringify({
                      access_token: 'short-access',
                      refresh_token: 'rotated-refresh',
                      token_type: 'Bearer',
                      expires_in: 1,
                    }),
                  ),
                )
                controller.close()
              },
            }),
          ),
      )
      const authorize = (signal: AbortSignal) =>
        authorizeMcp(management, kek, server.serverId, credentialId, server.endpoint, signal)
      const signal = new AbortController().signal
      await expect(openMcpSession(server.endpoint, authorize, signal)).rejects.toThrow(
        'mcp_unavailable',
      )
      expect(fetcher.mock.calls.map(([url]) => url)).toEqual([`${issuer}token`])
      const stored = await mcpToken(management, kek, server.serverId, credentialId)
      expect(stored.row).toMatchObject({ status: 'active', revision: 2, leaseId: null })
      expect(stored.value).toMatchObject({ refresh: 'rotated-refresh', expiresAt: now + 1000 })
      await expect(authorize(signal)).resolves.toMatchObject({ revision: 3 })
      const form = fetcher.mock.calls[1]?.[1]?.body
      expect(form instanceof URLSearchParams && form.get('refresh_token')).toBe('rotated-refresh')
    },
  )

  it.each(['refresh window', 'expired', 'active lease', 'stale lease'])(
    'never mutates credentials when closing a session during %s',
    async (state) => {
      const { server, fetcher, credentialId } = await connectedFixture()
      const { value } = await mcpToken(management, kek, server.serverId, credentialId)
      if (value.expiresAt === null) throw new Error('Expected expiry')
      const now = state === 'expired' ? value.expiresAt : value.expiresAt - 1
      vi.spyOn(Date, 'now').mockReturnValue(now)
      const leaseId = state.endsWith('lease') ? 'rotation' : null
      if (leaseId)
        await updateCredentialLease(management, {
          credentialId,
          leaseId,
          leaseExpiresAt: state === 'stale lease' ? now - 1 : now + 1,
        })
      fetcher.mockClear()
      await closeMcpSession(
        { endpoint: server.endpoint, sessionId: 'cleanup' },
        (signal, purpose) =>
          authorizeMcp(
            management,
            kek,
            server.serverId,
            credentialId,
            server.endpoint,
            signal,
            purpose,
          ),
      )
      expect(tokenCalls(fetcher.mock.calls)).toHaveLength(0)
      expect(
        fetcher.mock.calls.map(([url, options]) => [
          url,
          options?.method,
          new Headers(options?.headers).get('Authorization'),
        ]),
      ).toEqual(
        state === 'refresh window' ? [[server.endpoint, 'DELETE', 'Bearer access-fixture']] : [],
      )
      expect(await findCredentialById(management, credentialId)).toMatchObject({
        status: 'active',
        revision: 1,
        leaseId,
      })
    },
  )

  it('uses a short-lived non-refreshable token until actual expiry without refreshing', async () => {
    const { server, fetcher } = await setup()
    const start = await startMcpOAuth(management, kek, origin, server.serverId, browserNonce)
    fetcher.mockResolvedValueOnce(
      Response.json({ access_token: 'short-lived', token_type: 'Bearer', expires_in: 30 }),
    )
    const completed = await completeMcpOAuth(management, kek, origin, {
      state: new URL(start.authorizationUrl).searchParams.get('state') ?? '',
      browserNonce,
      code: 'code',
      issuer,
    })
    if (completed.status !== 'completed') throw new Error('Expected completion')
    const { value } = await mcpToken(management, kek, server.serverId, completed.credentialId)
    if (value.expiresAt === null) throw new Error('Expected expiry')
    const clock = vi.spyOn(Date, 'now').mockReturnValue(value.expiresAt - 1)
    const authorize = () =>
      authorizeMcp(
        management,
        kek,
        server.serverId,
        completed.credentialId,
        server.endpoint,
        new AbortController().signal,
      )
    await expect(authorize()).resolves.toMatchObject({
      access: 'short-lived',
      expiresAt: value.expiresAt,
    })
    clock.mockReturnValue(value.expiresAt)
    await expect(authorize()).rejects.toThrow('mcp_reauth_required')
    expect(tokenCalls(fetcher.mock.calls)).toHaveLength(1)
  })

  it('serializes refresh across callers and rotates the encrypted refresh token once', async () => {
    const { server, fetcher } = await setup()
    const original = fetcher.getMockImplementation()
    fetcher.mockImplementation(async (input, options) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.endsWith('/token')) {
        const form = new URLSearchParams(
          options?.body instanceof URLSearchParams || typeof options?.body === 'string'
            ? options.body
            : '',
        )
        const refreshing = form.get('grant_type') === 'refresh_token'
        if (refreshing) expect(form.get('refresh_token')).toBe('refresh-fixture')
        return Response.json({
          access_token: refreshing ? 'rotated-access' : 'access-fixture',
          refresh_token: refreshing ? 'rotated-refresh' : 'refresh-fixture',
          token_type: 'Bearer',
          expires_in: refreshing ? 3600 : 1,
        })
      }
      if (!original) throw new Error('Missing fixture')
      return original(input, options)
    })
    const start = await startMcpOAuth(management, kek, origin, server.serverId, browserNonce)
    const completed = await completeMcpOAuth(management, kek, origin, {
      state: new URL(start.authorizationUrl).searchParams.get('state') ?? '',
      browserNonce,
      code: 'code',
      issuer,
    })
    if (completed.status !== 'completed') throw new Error('Fixture authorization failed')
    const values = await Promise.all(
      [1, 2].map(() =>
        authorizeMcp(
          management,
          kek,
          server.serverId,
          completed.credentialId,
          server.endpoint,
          AbortSignal.timeout(5_000),
        ),
      ),
    )
    expect(values).toEqual([
      { access: 'rotated-access', revision: 2, expiresAt: expect.any(Number) },
      { access: 'rotated-access', revision: 2, expiresAt: expect.any(Number) },
    ])
    expect(tokenCalls(fetcher.mock.calls)).toHaveLength(2)
    const stored = await mcpToken(management, kek, server.serverId, completed.credentialId)
    expect(stored.value.kind === 'mcp_oauth' && stored.value.refresh).toBe('rotated-refresh')
  })

  it('saves a rotated refresh when the returned scope only adds surrounding spaces', async () => {
    const { server, fetcher } = await setup()
    const original = fetcher.getMockImplementation()
    fetcher.mockImplementation(async (input, options) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.endsWith('/token')) {
        const form = new URLSearchParams(
          options?.body instanceof URLSearchParams || typeof options?.body === 'string'
            ? options.body
            : '',
        )
        const refreshing = form.get('grant_type') === 'refresh_token'
        return Response.json({
          access_token: refreshing ? 'rotated-access' : 'access-fixture',
          refresh_token: refreshing ? 'rotated-refresh' : 'refresh-fixture',
          token_type: 'Bearer',
          expires_in: 3600,
          scope: refreshing ? ' read write ' : 'read write',
        })
      }
      if (!original) throw new Error('Missing fixture')
      return original(input, options)
    })
    const start = await startMcpOAuth(
      management,
      kek,
      origin,
      server.serverId,
      browserNonce,
      undefined,
      'read write',
    )
    const completed = await completeMcpOAuth(management, kek, origin, {
      state: new URL(start.authorizationUrl).searchParams.get('state') ?? '',
      browserNonce,
      code: 'code',
      issuer,
    })
    if (completed.status !== 'completed') throw new Error('Fixture authorization failed')
    const before = await mcpToken(management, kek, server.serverId, completed.credentialId)
    if (before.value.expiresAt === null) throw new Error('Expected expiry')
    vi.spyOn(Date, 'now').mockReturnValue(before.value.expiresAt - 1_000)
    await expect(
      authorizeMcp(
        management,
        kek,
        server.serverId,
        completed.credentialId,
        server.endpoint,
        AbortSignal.timeout(5_000),
      ),
    ).resolves.toMatchObject({ access: 'rotated-access' })
    const stored = await mcpToken(management, kek, server.serverId, completed.credentialId)
    expect(stored.row).toMatchObject({ status: 'active' })
    expect(stored.value).toMatchObject({ refresh: 'rotated-refresh', scope: ' read write ' })
  })

  it.each([
    { status: 401, order: 'before' },
    { status: 403, order: 'before' },
    { status: 401, order: 'after' },
    { status: 403, order: 'after' },
  ])(
    'does not invalidate a rotating credential for a delayed HTTP $status $order refresh persistence',
    async ({ status, order }) => {
      const { server, fetcher } = await setup()
      const start = await startMcpOAuth(management, kek, origin, server.serverId, browserNonce)
      const completed = await completeMcpOAuth(management, kek, origin, {
        state: new URL(start.authorizationUrl).searchParams.get('state') ?? '',
        browserNonce,
        code: 'code',
        issuer,
      })
      if (completed.status !== 'completed') throw new Error('Fixture authorization failed')
      const sent = Promise.withResolvers<void>()
      const response = Promise.withResolvers<Response>()
      const exchangeStarted = Promise.withResolvers<void>()
      const allowRotation = Promise.withResolvers<void>()
      const original = fetcher.getMockImplementation()
      let remoteCalls = 0
      let cleanupToken = ''
      fetcher.mockImplementation(async (input, options) => {
        if (input === server.endpoint) {
          if (options?.method === 'DELETE') {
            cleanupToken = new Headers(options.headers).get('Authorization') ?? ''
            return new Response(null, { status: 204 })
          }
          const request = v.parse(
            v.object({ method: v.string(), id: v.optional(v.number()) }),
            typeof options?.body === 'string' ? JSON.parse(options.body) : undefined,
          )
          if (request.method === 'initialize')
            return Response.json(
              {
                jsonrpc: '2.0',
                id: request.id,
                result: {
                  protocolVersion: MCP_PROTOCOL,
                  capabilities: { tools: {} },
                  serverInfo: { name: 'fixture', version: '1' },
                },
              },
              { headers: { 'Mcp-Session-Id': 'fixture' } },
            )
          if (request.method === 'notifications/initialized')
            return new Response(null, { status: 202 })
          remoteCalls++
          expect(new Headers(options?.headers).get('Authorization')).toBe('Bearer access-fixture')
          sent.resolve()
          return response.promise
        }
        if (input === 'https://auth.example.com/token') {
          exchangeStarted.resolve()
          await allowRotation.promise
          return Response.json({
            access_token: 'rotated-access',
            refresh_token: 'rotated-refresh',
            token_type: 'Bearer',
            expires_in: 3600,
          })
        }
        if (!original) throw new Error('Missing fixture')
        return original(input, options)
      })
      const authorize: McpAuthorization = async (signal, purpose) => ({
        ...(await authorizeMcp(
          management,
          kek,
          server.serverId,
          completed.credentialId,
          server.endpoint,
          signal,
          purpose,
        )),
        onAuthenticationFailure: (failure: string, revision: number) =>
          markMcpAuthenticationFailure(
            management,
            server.serverId,
            completed.credentialId,
            failure,
            revision,
          ),
      })
      const session = await openMcpSession(server.endpoint, authorize, AbortSignal.timeout(5_000))
      const pending = callMcpTool(session, { name: 'read' }, authorize, AbortSignal.timeout(5_000))
      const rejected = expect(pending).rejects.toThrow(
        status === 401 ? 'mcp_auth_required' : 'mcp_scope_required',
      )
      await sent.promise
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3_600_000)
      const rotation = authorize(AbortSignal.timeout(5_000), 'request')
      await exchangeStarted.promise
      if (order === 'before') {
        response.resolve(new Response(null, { status }))
        await rejected
      }
      allowRotation.resolve()
      expect(await rotation).toMatchObject({
        access: 'rotated-access',
        revision: 2,
      })
      if (order === 'after') {
        response.resolve(new Response(null, { status }))
        await rejected
      }
      await closeMcpSession(session, authorize)
      expect(cleanupToken).toBe('Bearer rotated-access')
      expect(remoteCalls).toBe(1)
      expect(tokenCalls(fetcher.mock.calls)).toHaveLength(2)
      expect(
        (await mcpToken(management, kek, server.serverId, completed.credentialId)).row,
      ).toMatchObject({ status: 'active', revision: 2 })
      await markMcpAuthenticationFailure(
        management,
        server.serverId,
        completed.credentialId,
        status === 401 ? 'mcp_auth_required' : 'mcp_scope_required',
        2,
      )
      expect(await findCredentialById(management, completed.credentialId)).toMatchObject({
        status: 'needs_reauth',
        revision: 2,
      })
    },
  )

  it.each(['pending', 'committed'])(
    'revokes locally without submitting an unconfirmed token when rotation is %s at erase',
    async (rotation) => {
      const { server, fetcher, credentialId } = await connectedFixture()
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3_600_000)
      const exchange = Promise.withResolvers<void>()
      const allowRotation = Promise.withResolvers<void>()
      fetcher.mockImplementationOnce(async () => {
        exchange.resolve()
        await allowRotation.promise
        return Response.json({
          access_token: 'rotated-access',
          refresh_token: 'rotated-refresh',
          token_type: 'Bearer',
          expires_in: 3600,
        })
      })
      const batch = management.batch.bind(management)
      vi.spyOn(management, 'batch').mockImplementationOnce(async (statements) => {
        const refreshing = authorizeMcp(
          management,
          kek,
          server.serverId,
          credentialId,
          server.endpoint,
          AbortSignal.timeout(5_000),
        )
        await exchange.promise
        if (rotation === 'pending') {
          const erased = await batch(statements)
          allowRotation.resolve()
          await expect(refreshing).rejects.toThrow('mcp_reauth_required')
          return erased
        }
        allowRotation.resolve()
        expect(await refreshing).toEqual({
          access: 'rotated-access',
          revision: 2,
          expiresAt: expect.any(Number),
        })
        return batch(statements)
      })
      expect(await disconnectMcp(management, kek, server.serverId, credentialId)).toEqual({
        status: 'revoked',
        externalRevocation: 'unavailable',
      })
      expect(await findCredentialById(management, credentialId)).toMatchObject({
        status: 'revoked',
        ciphertext: null,
        leaseId: null,
      })
      expect(fetcher.mock.calls.filter(([url]) => url === `${issuer}revoke`)).toHaveLength(0)
      expect(tokenCalls(fetcher.mock.calls)).toHaveLength(2)
    },
  )

  it.each([
    [200, 'succeeded'],
    [202, 'failed'],
    [204, 'failed'],
  ] as const)(
    'disconnects locally and classifies HTTP %i revocation as %s',
    async (status, externalRevocation) => {
      const { server, credentialId, fetcher } = await connectedFixture()
      fetcher.mockResolvedValueOnce(new Response(null, { status }))
      const disconnect = () => disconnectMcp(management, kek, server.serverId, credentialId)
      expect(await disconnect()).toEqual({ status: 'revoked', externalRevocation })
      expect(await findCredentialById(management, credentialId)).toMatchObject({
        status: 'revoked',
        ciphertext: null,
      })
      expect(await disconnect()).toEqual({ status: 'revoked', externalRevocation: 'unavailable' })
      expect(fetcher.mock.calls.filter(([url]) => url === `${issuer}revoke`)).toHaveLength(1)
    },
  )

  it('two disconnects that read the same credential produce one audit and one revocation request', async () => {
    const { server, credentialId, fetcher } = await connectedFixture()
    const disconnect = () => disconnectMcp(management, kek, server.serverId, credentialId)
    const batch = management.batch.bind(management)
    vi.spyOn(management, 'batch').mockImplementationOnce(async (statements) => {
      expect(await disconnect()).toEqual({ status: 'revoked', externalRevocation: 'succeeded' })
      return batch(statements)
    })
    expect(await disconnect()).toEqual({ status: 'revoked', externalRevocation: 'unavailable' })
    const calls = fetcher.mock.calls.filter(([url]) => url === `${issuer}revoke`)
    expect(calls).toHaveLength(1)
    const body = calls[0]?.[1]?.body
    expect(body instanceof URLSearchParams && body.get('token')).toBe('refresh-fixture')
    const audit = await listAuditByTarget(management, { targetId: server.serverId })
    expect(audit.filter((event) => event.action === 'mcp.disconnect')).toHaveLength(1)
  })

  it.each(['before', 'after'] as const)(
    'cancelling %s refresh dispatch preserves only the safe retry',
    async (phase) => {
      const { server, fetcher, credentialId } = await connectedFixture()
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3_600_000)
      const caller = new AbortController()
      fetcher.mockClear()
      if (phase === 'before') {
        const claim = vaultRepository.claimMcpCredentialLease
        vi.spyOn(vaultRepository, 'claimMcpCredentialLease').mockImplementationOnce(
          async (...args) => {
            const result = await claim(...args)
            caller.abort(new Error('cancelled'))
            return result
          },
        )
      } else {
        fetcher.mockImplementationOnce(async () => {
          caller.abort()
          throw new Error('Refresh acknowledgement lost')
        })
      }
      const authorize = (signal: AbortSignal) =>
        authorizeMcp(management, kek, server.serverId, credentialId, server.endpoint, signal)
      await expect(authorize(caller.signal)).rejects.toThrow(
        phase === 'before' ? 'cancelled' : 'mcp_reauth_required',
      )
      expect(await findCredentialById(management, credentialId)).toMatchObject({
        status: phase === 'before' ? 'active' : 'needs_reauth',
        revision: 1,
        leaseId: null,
      })
      expect(tokenCalls(fetcher.mock.calls)).toHaveLength(phase === 'before' ? 0 : 1)
      if (phase === 'before')
        await expect(authorize(new AbortController().signal)).resolves.toMatchObject({
          revision: 2,
        })
      else await expect(authorize(new AbortController().signal)).rejects.toThrow()
      expect(tokenCalls(fetcher.mock.calls)).toHaveLength(1)
    },
  )

  it('an expired refresh lease requires reauthorization rather than replay, and remains disconnectable', async () => {
    const { server, fetcher } = await setup()
    const start = await startMcpOAuth(management, kek, origin, server.serverId, browserNonce)
    const completed = await completeMcpOAuth(management, kek, origin, {
      state: new URL(start.authorizationUrl).searchParams.get('state') ?? '',
      browserNonce,
      code: 'code',
      issuer,
    })
    if (completed.status !== 'completed') throw new Error('Fixture authorization failed')
    await updateCredentialLease(management, {
      credentialId: completed.credentialId,
      leaseId: 'interrupted-refresh',
      leaseExpiresAt: Date.now() - 1,
    })
    await expect(
      authorizeMcp(
        management,
        kek,
        server.serverId,
        completed.credentialId,
        server.endpoint,
        AbortSignal.timeout(1_000),
      ),
    ).rejects.toThrow('mcp_reauth_required')
    expect(tokenCalls(fetcher.mock.calls)).toHaveLength(1)
    expect(
      (await disconnectMcp(management, kek, server.serverId, completed.credentialId)).status,
    ).toBe('revoked')
    expect(
      (await disconnectMcp(management, kek, server.serverId, completed.credentialId)).status,
    ).toBe('revoked')
  })

  it('binds PKCE, resource and browser without a user identity; creates no agent grant and never returns tokens', async () => {
    const { server, fetcher } = await setup()
    const started = await startMcpOAuth(management, kek, origin, server.serverId, browserNonce)
    const authorization = new URL(started.authorizationUrl)
    const state = authorization.searchParams.get('state') ?? ''
    expect(authorization.searchParams.get('code_challenge_method')).toBe('S256')
    expect(authorization.searchParams.get('resource')).toBe(server.endpoint)
    expect(authorization.searchParams.get('redirect_uri')).toBe(`${origin}/auth/mcp/callback`)
    expect(authorization.searchParams.get('code_challenge')).toHaveLength(43)
    await expect(
      completeMcpOAuth(management, kek, origin, {
        state,
        browserNonce: 'different-browser-nonce-at-least-32-chars',
        code: 'code',
        issuer,
      }),
    ).rejects.toThrow('mcp_auth_callback_invalid')
    await expect(
      completeMcpOAuth(management, kek, origin, {
        state,
        browserNonce,
        code: 'code',
        issuer: 'https://evil.example.com/',
      }),
    ).rejects.toThrow('mcp_auth_binding_changed')
    const completed = await completeMcpOAuth(management, kek, origin, {
      state,
      browserNonce,
      code: 'code',
      issuer,
    })
    expect(completed.status).toBe('completed')
    if (completed.status !== 'completed') throw new Error('Expected completion')
    expect(JSON.stringify(completed)).not.toContain('access-fixture')
    expect(
      (await mcpToken(management, kek, server.serverId, completed.credentialId)).value.access,
    ).toBe('access-fixture')
    expect(() => parseCredential('mcp_oauth', '{}')).toThrow(
      'credential_unavailable: wrong purpose',
    )
    const calls = tokenCalls(fetcher.mock.calls)
    expect(calls).toHaveLength(1)
    const body = calls[0]?.[1]?.body
    if (!(body instanceof URLSearchParams)) throw new Error('Expected token form')
    const verifier = body.get('code_verifier') ?? ''
    const bytes = new Uint8Array(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)),
    )
    const challenge = btoa(String.fromCharCode(...bytes))
      .replaceAll('+', '-')
      .replaceAll('/', '_')
      .replace(/=+$/u, '')
    expect(challenge).toBe(authorization.searchParams.get('code_challenge'))
    await expect(
      completeMcpOAuth(management, kek, origin, { state, browserNonce, code: 'code', issuer }),
    ).rejects.toThrow('mcp_auth_callback_invalid')
    expect(tokenCalls(fetcher.mock.calls)).toHaveLength(1)
    const transaction = await getMcpOauthTransactionById(management, {
      transactionId: started.transactionId,
    })
    const verifierRow = await findCredentialById(management, transaction?.verifierId ?? '')
    expect(verifierRow?.ciphertext).toBeNull()
  })

  it('does not issue a credential or change terminal verifier state when the token response arrives after recovery', async () => {
    const { server, fetcher } = await setup()
    const started = await startMcpOAuth(management, kek, origin, server.serverId, browserNonce)
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<Response>()
    fetcher.mockImplementationOnce(() => {
      entered.resolve()
      return release.promise
    })
    const pending = completeMcpOAuth(management, kek, origin, {
      state: new URL(started.authorizationUrl).searchParams.get('state') ?? '',
      browserNonce,
      code: 'code',
      issuer,
    })
    await entered.promise
    vi.spyOn(Date, 'now').mockReturnValue(started.expiresAt + 1)
    await manageMcpOAuth(management, kek, origin, {
      operation: 'status',
      serverId: server.serverId,
    })
    const tx = await getMcpOauthTransactionById(management, {
      transactionId: started.transactionId,
    })
    if (!tx) throw new Error('Missing transaction')
    expect(tx).toMatchObject({ status: 'reauth_required', credentialId: null })
    const verifier = await findCredentialById(management, tx.verifierId)
    expect(verifier).toMatchObject({ status: 'revoked', ciphertext: null })
    vi.spyOn(Date, 'now').mockReturnValue(started.expiresAt + 2)
    release.resolve(Response.json({ access_token: 'late-fixture', token_type: 'Bearer' }))
    await expect(pending).rejects.toThrow('mcp_reauth_required')
    expect(await listMcpServerCredentials(management, server.serverId)).toEqual([])
    expect(
      await getMcpOauthTransactionById(management, { transactionId: tx.transactionId }),
    ).toEqual(tx)
    expect(await findCredentialById(management, tx.verifierId)).toEqual(verifier)
    expect(tokenCalls(fetcher.mock.calls)).toHaveLength(1)
  })

  it('rolls back credential issuance if the server revision changes at the completion batch', async () => {
    const { server, fetcher } = await setup()
    const started = await startMcpOAuth(management, kek, origin, server.serverId, browserNonce)
    const batch = management.batch.bind(management)
    vi.spyOn(management, 'batch').mockImplementationOnce(async (statements) => {
      await updateMcpServerRevision(management, {
        serverId: server.serverId,
        revision: server.revision + 1,
      })
      return batch(statements)
    })
    const callback = {
      state: new URL(started.authorizationUrl).searchParams.get('state') ?? '',
      browserNonce,
      code: 'code',
      issuer,
    }
    await expect(completeMcpOAuth(management, kek, origin, callback)).rejects.toThrow(
      'mcp_reauth_required',
    )
    const tx = await getMcpOauthTransactionById(management, {
      transactionId: started.transactionId,
    })
    if (!tx) throw new Error('Missing transaction')
    expect(tx).toMatchObject({ status: 'reauth_required', credentialId: null })
    expect(await findCredentialById(management, tx.verifierId)).toMatchObject({
      status: 'revoked',
      ciphertext: null,
    })
    expect(await listMcpServerCredentials(management, server.serverId)).toEqual([])
    expect(
      await findAuditByOpId(management, `mcp.oauth.complete:${tx.transactionId}`),
    ).toBeUndefined()
    await expect(completeMcpOAuth(management, kek, origin, callback)).rejects.toThrow(
      'mcp_auth_callback_invalid',
    )
    expect(tokenCalls(fetcher.mock.calls)).toHaveLength(1)
  })

  it('returns the committed credential after a lost completion acknowledgement without replay', async () => {
    const { server, fetcher } = await setup()
    const started = await startMcpOAuth(management, kek, origin, server.serverId, browserNonce)
    const batch = management.batch.bind(management)
    vi.spyOn(management, 'batch').mockImplementationOnce(async (statements) => {
      await batch(statements)
      throw new Error('lost completion acknowledgement')
    })
    const callback = {
      state: new URL(started.authorizationUrl).searchParams.get('state') ?? '',
      browserNonce,
      code: 'code',
      issuer,
    }
    const result = await completeMcpOAuth(management, kek, origin, callback)
    const tx = await getMcpOauthTransactionById(management, {
      transactionId: started.transactionId,
    })
    if (!tx?.credentialId) throw new Error('Missing issued credential')
    expect(tx.status).toBe('completed')
    expect(result).toEqual({
      status: 'completed',
      transactionId: started.transactionId,
      serverId: server.serverId,
      credentialId: tx.credentialId,
      requestId: null,
      expiryKnown: true,
    })
    expect(await listMcpServerCredentials(management, server.serverId)).toMatchObject([
      { credentialId: tx.credentialId, status: 'active' },
    ])
    expect(await findCredentialById(management, tx.verifierId)).toMatchObject({
      status: 'revoked',
      ciphertext: null,
    })
    await expect(completeMcpOAuth(management, kek, origin, callback)).rejects.toThrow(
      'mcp_auth_callback_invalid',
    )
    expect(tokenCalls(fetcher.mock.calls)).toHaveLength(1)
  })

  it('makes a failed exchange terminal rather than replaying a code', async () => {
    const { server, fetcher } = await setup()
    const started = await startMcpOAuth(management, kek, origin, server.serverId, browserNonce)
    const state = new URL(started.authorizationUrl).searchParams.get('state') ?? ''
    fetcher.mockRejectedValue(new Error('secret upstream diagnostic'))
    await expect(
      completeMcpOAuth(management, kek, origin, { state, browserNonce, code: 'code', issuer }),
    ).rejects.toThrow('mcp_reauth_required')
    await expect(
      completeMcpOAuth(management, kek, origin, { state, browserNonce, code: 'code', issuer }),
    ).rejects.toThrow('mcp_auth_callback_invalid')
    expect(tokenCalls(fetcher.mock.calls)).toHaveLength(1)
  })

  it('preserves the terminal verifier when two expiry sweeps select the same transaction', async () => {
    const { server } = await setup()
    const started = await startMcpOAuth(management, kek, origin, server.serverId, browserNonce)
    const first = started.expiresAt + 1
    const second = first + 1
    const batch = management.batch.bind(management)
    vi.spyOn(management, 'batch').mockImplementationOnce(async (statements) => {
      await recoverMcpOAuth(management, second)
      return batch(statements)
    })
    await recoverMcpOAuth(management, first)
    const tx = await getMcpOauthTransactionById(management, {
      transactionId: started.transactionId,
    })
    if (!tx) throw new Error('Missing transaction')
    expect(tx).toMatchObject({ status: 'reauth_required', credentialId: null })
    expect(await findCredentialById(management, tx.verifierId)).toMatchObject({
      status: 'revoked',
      ciphertext: null,
      revokedAt: second,
    })
  })

  it('returns the newest 100 OAuth transactions in status', async () => {
    const { server } = await setup()
    const started = await startMcpOAuth(management, kek, origin, server.serverId, browserNonce)
    const tx = await getMcpOauthTransactionById(management, {
      transactionId: started.transactionId,
    })
    if (!tx) throw new Error('Missing transaction')
    const older = Array.from({ length: 100 }, () => ({
      ...tx,
      transactionId: uuidv7(),
      stateDigest: uuidv7(),
      status: 'denied',
      createdAt: tx.createdAt - 1,
      verifierId: uuidv7(),
    }))
    await runBatch(
      management,
      older.map((row) => insertMcpOauthTransactionWithStatusStatement(management, row)),
    )
    const expected = [
      tx,
      ...older.toSorted((a, b) => b.transactionId.localeCompare(a.transactionId)).slice(0, 99),
    ]
    expect(
      await manageMcpOAuth(management, kek, origin, {
        operation: 'status',
        serverId: server.serverId,
      }),
    ).toEqual({
      transactions: expected.map(({ transactionId, status, expiresAt }) => ({
        transactionId,
        status,
        expiresAt,
      })),
      credentials: [],
    })
  })

  it('recovers a verifier left active after denial without changing the denial', async () => {
    const { server } = await setup()
    const started = await startMcpOAuth(management, kek, origin, server.serverId, browserNonce)
    await claimMcpOAuthTransaction(management, started.transactionId, 'denied')
    const row = await getMcpOauthTransactionById(management, {
      transactionId: started.transactionId,
    })
    if (!row) throw new Error('Missing transaction')
    await recoverMcpOAuth(management)
    expect(await findCredentialById(management, row.verifierId)).toMatchObject({
      status: 'revoked',
      ciphertext: null,
    })
    expect(
      await getMcpOauthTransactionById(management, { transactionId: started.transactionId }),
    ).toMatchObject({ status: 'denied' })
  })

  it('rejects an initial registration token for an unknown server without storing a credential', async () => {
    const serverId = uuidv7()
    await expect(
      manageMcpOAuth(management, kek, origin, {
        operation: 'initial-token',
        serverId,
        issuer,
        registrationEndpoint: `${issuer}register`,
        secret: 'fixture',
      }),
    ).rejects.toThrow('mcp_server_not_found')
    expect(await listMcpServerCredentials(management, serverId)).toEqual([])
  })

  it('erases denied transactions without exchanging codes', async () => {
    const { server, fetcher } = await setup()
    const started = await startMcpOAuth(management, kek, origin, server.serverId, browserNonce)
    const state = new URL(started.authorizationUrl).searchParams.get('state') ?? ''
    expect(
      await completeMcpOAuth(management, kek, origin, {
        state,
        browserNonce,
        denied: true,
        issuer,
      }),
    ).toEqual({
      status: 'denied',
      transactionId: started.transactionId,
      serverId: server.serverId,
    })
    expect(tokenCalls(fetcher.mock.calls)).toHaveLength(0)
  })

  it('keeps one credential when the same token is saved again, until it is revoked', async () => {
    const { server } = await setup()
    const save = (secret: string | null) => putMcpBearer(management, kek, server.serverId, secret)
    const first = await save('repeated')
    expect(await save('repeated')).toEqual(first)
    expect((await save('another')).credentialId).not.toBe(first.credentialId)
    expect(await save(null)).toEqual(await save(null))
    await disconnectMcp(management, kek, server.serverId, first.credentialId)
    expect((await save('repeated')).credentialId).not.toBe(first.credentialId)
  })

  it('isolates bearer credentials by server and endpoint, and revokes locally', async () => {
    const { server } = await setup()
    const other = await setup()
    const created = await putMcpBearer(management, kek, server.serverId, 'bearer-fixture')
    await expect(
      mcpToken(management, kek, other.server.serverId, created.credentialId),
    ).rejects.toThrow('mcp_auth_required')
    await expect(
      authorizeMcp(
        management,
        kek,
        server.serverId,
        created.credentialId,
        'https://other.example.com/mcp',
        AbortSignal.timeout(1000),
      ),
    ).rejects.toThrow('mcp_auth_binding_changed')
    expect(
      await authorizeMcp(
        management,
        kek,
        server.serverId,
        created.credentialId,
        server.endpoint,
        AbortSignal.timeout(1000),
      ),
    ).toEqual({ access: 'bearer-fixture', revision: 1, expiresAt: null })
    expect(await disconnectMcp(management, kek, server.serverId, created.credentialId)).toEqual({
      status: 'revoked',
      externalRevocation: 'unavailable',
    })
    await expect(mcpToken(management, kek, server.serverId, created.credentialId)).rejects.toThrow(
      'mcp_auth_required',
    )
  })
})
