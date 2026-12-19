import { describe, expect, it, vi } from 'vite-plus/test'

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

describe('GET /oauth/mcp-client.json', () => {
  it('returns validated client metadata JSON with no-store cache headers', async () => {
    mcpAuth.mockReset()
    mcpAuth.mockResolvedValue(VALID_METADATA)

    const response = await handler()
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

      const response = await handler()
      expect(response.status).toBe(404)
      expect(response.headers.get('cache-control')).toBe('no-store')
      expect(await response.json()).toEqual({ error: 'mcp_ui_origin_unconfigured' })
    }
  })

  it('rethrows unrelated errors instead of masking internal failures as 404', async () => {
    mcpAuth.mockReset()
    mcpAuth.mockRejectedValue(new Error('rpc_transport_down'))

    await expect(handler()).rejects.toThrow('rpc_transport_down')
  })
})
