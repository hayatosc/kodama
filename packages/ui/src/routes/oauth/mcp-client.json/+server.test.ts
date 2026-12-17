import { describe, expect, it, vi } from 'vite-plus/test'
import type { GET } from './+server.js'

const { mcpAuth } = vi.hoisted(() => ({
  mcpAuth: vi.fn(),
}))

vi.mock('#shared/server/agent-service.server.js', () => ({
  agentService: () => ({ mcpAuth }),
}))

const { GET: handler } = await import('./+server.js')

const VALID_METADATA = {
  client_id: 'https://kodama.example.com/oauth/mcp-client.json',
  client_name: 'Kodama',
  redirect_uris: ['https://kodama.example.com/auth/mcp/callback'],
  grant_types: ['authorization_code', 'refresh_token'],
  response_types: ['code'],
  token_endpoint_auth_method: 'none',
}

function createEvent(): Parameters<typeof GET>[0] {
  const cookies: Parameters<typeof GET>[0]['cookies'] = {
    get: () => undefined,
    getAll: () => [],
    set: () => {},
    delete: () => {},
    parse: (str) => {
      const pair = str.split(';', 1)[0] ?? ''
      const eq = pair.indexOf('=')
      return eq >= 0
        ? { name: pair.slice(0, eq).trim(), value: pair.slice(eq + 1) }
        : { name: pair.trim(), value: undefined }
    },
    serialize: () => '',
  }
  return {
    cookies,
    fetch: globalThis.fetch,
    getClientAddress: () => '127.0.0.1',
    locals: { operator: { email: 'operator@example.com' } },
    params: {},
    platform: {},
    request: new Request('https://kodama.example.com/oauth/mcp-client.json'),
    route: { id: '/oauth/mcp-client.json' },
    setHeaders: () => {},
    url: new URL('https://kodama.example.com/oauth/mcp-client.json'),
    isDataRequest: false,
    isSubRequest: false,
    isRemoteRequest: false,
    tracing: {
      enabled: false,
      root: {
        name: 'root',
        startTime: [0, 0],
        endTime: null,
        attributes: {},
        setAttribute: () => {},
        setAttributes: () => {},
        end: () => {},
        recordException: () => {},
      },
      current: {
        name: 'current',
        startTime: [0, 0],
        endTime: null,
        attributes: {},
        setAttribute: () => {},
        setAttributes: () => {},
        end: () => {},
        recordException: () => {},
      },
    },
  }
}

describe('GET /oauth/mcp-client.json', () => {
  it('returns validated client metadata JSON with no-store cache headers', async () => {
    mcpAuth.mockReset()
    mcpAuth.mockResolvedValue(VALID_METADATA)

    const response = await handler(createEvent())
    expect(mcpAuth).toHaveBeenCalledWith({ operation: 'metadata' })
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('content-type')).toContain('application/json')
    expect(await response.json()).toEqual(VALID_METADATA)
  })

  it('returns 404 json when KODAMA_UI_ORIGIN or MCP endpoint is unconfigured', async () => {
    for (const code of ['mcp_ui_origin_invalid', 'mcp_endpoint_invalid']) {
      mcpAuth.mockReset()
      mcpAuth.mockRejectedValue(new Error(code))

      const response = await handler(createEvent())
      expect(response.status).toBe(404)
      expect(response.headers.get('cache-control')).toBe('no-store')
      expect(await response.json()).toEqual({ error: 'mcp_ui_origin_unconfigured' })
    }
  })

  it('rethrows unrelated errors instead of masking internal failures as 404', async () => {
    mcpAuth.mockReset()
    mcpAuth.mockRejectedValue(new Error('rpc_transport_down'))

    await expect(handler(createEvent())).rejects.toThrow('rpc_transport_down')
  })
})
