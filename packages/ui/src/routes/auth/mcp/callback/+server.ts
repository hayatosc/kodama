/**
 * `GET /auth/mcp/callback`: authenticated shared OAuth 2.1 callback. Verifies the browser-binding
 * cookie, completes the single-use PKCE exchange through `AgentService.mcpAuth`, and redirects with
 * `Cache-Control: no-store` and `Referrer-Policy: no-referrer` to the fixed `/auth/mcp/result` page.
 *
 * @module
 */

import { dev } from '$app/env'
import { resolve } from '$app/paths'
import { agentService } from '#shared/server/agent-service.server.js'
import {
  consumeMcpPendingServerCookie,
  handleMcpOAuthCallback,
  readMcpBrowserNonce,
} from '#shared/server/mcp-oauth.server.js'
import { syncMcpServerToAgents } from '#shared/server/mcp-sync.server.js'
import type { RequestHandler } from './$types'

export const GET: RequestHandler = async ({ cookies, url }) => {
  const rpc = agentService()
  const browserNonce = readMcpBrowserNonce(cookies, url, dev)
  const pendingServerId = consumeMcpPendingServerCookie(cookies, url, dev)
  const result = await handleMcpOAuthCallback({
    url,
    browserNonce,
    complete: (input) => rpc.mcpAuth(input),
  })
  if (
    result.search.startsWith('?outcome=completed') &&
    !result.search.includes('discovery=') &&
    pendingServerId
  ) {
    try {
      await syncMcpServerToAgents(rpc, { serverId: pendingServerId, discover: true })
    } catch {
      // Credential is saved; operator can inspect any discovery issue inside #settings/mcp.
    }
  }
  return new Response(null, {
    status: 303,
    headers: {
      ...result.headers,
      location: `${resolve('/auth/mcp/result')}${result.search}`,
    },
  })
}
