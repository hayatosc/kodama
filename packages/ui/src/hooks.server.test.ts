import { describe, expect, it, vi } from 'vite-plus/test'
import { authenticateHookRequest } from '#shared/server/mcp-oauth.server.js'

const settings = { teamDomain: 'example.cloudflareaccess.com', audience: 'aud' }

function mockEvent(url: string, method = 'GET') {
  const parsed = new URL(url)
  return {
    request: new Request(parsed, { method }),
    url: parsed,
    locals: {},
  }
}

describe('hooks.server authentication boundary', () => {
  it('allows unauthenticated GET/HEAD to /oauth/mcp-client.json even when Access is configured', async () => {
    const resolve = vi.fn(async () => new Response('ok', { status: 200 }))
    for (const method of ['GET', 'HEAD']) {
      const response = await authenticateHookRequest(
        mockEvent('https://kodama.example.com/oauth/mcp-client.json', method),
        resolve,
        settings,
        { dev: false },
      )
      expect(response.status).toBe(200)
    }
    expect(resolve).toHaveBeenCalledTimes(2)
  })

  it('requires Access JWT for every other route, including file downloads', async () => {
    const resolve = vi.fn(async () => new Response('ok', { status: 200 }))
    for (const [path, method] of [
      ['/oauth/mcp-client.json', 'POST'],
      ['/auth/mcp/callback', 'GET'],
      ['/auth/mcp/connect', 'GET'],
      ['/auth/mcp/result', 'GET'],
      ['/api/agents/agent/files/file', 'GET'],
    ]) {
      const response = await authenticateHookRequest(
        mockEvent(`https://kodama.example.com${path}`, method),
        resolve,
        settings,
        { dev: false },
      )
      expect(response.status).toBe(403)
    }
    expect(resolve).not.toHaveBeenCalled()
  })
})
