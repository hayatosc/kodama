/**
 * The service binding to `AgentService`, for server code: remote functions and `+server.ts`
 * routes. Browser code never imports this module.
 *
 * @module
 */

import { error } from '@sveltejs/kit'
import { env } from 'cloudflare:workers'
import type { AgentServiceRpc } from '#shared/api/agent-service.js'

/**
 * The `AGENT_SERVICE` binding, from the Worker's environment (in `vite dev`, the adapter's
 * platform proxy, which reaches a locally running agents Worker through the dev registry).
 *
 * @throws A 503 `HttpError` when the Worker has no `AGENT_SERVICE` binding.
 */
export function agentService(): AgentServiceRpc {
  const service = env.AGENT_SERVICE
  if (!service) error(503, 'The agents Worker is not reachable')
  return service
}

/** The Access settings of the Worker's environment; empty strings while they are unset. */
export function accessSettings(): { teamDomain: string; audience: string } {
  return { teamDomain: env.ACCESS_TEAM_DOMAIN ?? '', audience: env.ACCESS_AUD ?? '' }
}
