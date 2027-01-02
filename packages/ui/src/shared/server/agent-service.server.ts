import { error } from '@sveltejs/kit'
import { env } from 'cloudflare:workers'
import type { AgentServiceRpc } from '#shared/api/agent-service.js'

export function agentService(): AgentServiceRpc {
  const service = env.AGENT_SERVICE
  if (!service) error(503, 'The agents Worker is not reachable')
  return service
}

export function accessSettings(): { teamDomain: string; audience: string } {
  return { teamDomain: env.ACCESS_TEAM_DOMAIN ?? '', audience: env.ACCESS_AUD ?? '' }
}
