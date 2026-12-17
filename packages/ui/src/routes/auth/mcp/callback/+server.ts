/**
 * `GET /auth/mcp/callback`: authenticated shared OAuth 2.1 callback. Verifies the browser-binding
 * cookie, completes the single-use PKCE exchange through `AgentService.mcpAuth`, syncs the
 * transaction's verified server for non-chat flows, and redirects with `Cache-Control: no-store`
 * and `Referrer-Policy: no-referrer` to the fixed `/auth/mcp/result` page.
 *
 * @module
 */

import { dev } from '$app/env'
import { resolve } from '$app/paths'
import { agentService } from '#shared/server/agent-service.server.js'
import { handleMcpOAuthCallback, readMcpBrowserNonce } from '#shared/server/mcp-oauth.server.js'
import { syncMcpServerToAgents } from '#shared/server/mcp-sync.server.js'
import type { RequestHandler } from './$types'

export const GET: RequestHandler = async ({ cookies, url }) => {
  const rpc = agentService()
  const browserNonce = readMcpBrowserNonce(cookies, url, dev)
  const result = await handleMcpOAuthCallback({
    url,
    browserNonce,
    complete: (input) => rpc.mcpAuth(input),
    sync: async ({ serverId, credentialId }) => {
      const synced = await syncMcpServerToAgents(rpc, {
        serverId,
        credentialId,
        discover: true,
        optIn: true,
      })
      if (!synced.server.enabled) return 'disabled'
      if (!synced.server.catalogDigest) return 'failed'
      if (synced.failedAgents > 0) {
        return synced.committedAgents > 0 ? 'partial' : 'failed'
      }
      if (synced.pendingAgents > 0) return 'pending'
      return 'synced'
    },
  })
  return new Response(null, {
    status: 303,
    headers: {
      ...result.headers,
      location: `${resolve('/auth/mcp/result')}${result.search}`,
    },
  })
}
