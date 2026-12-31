import { error } from '@sveltejs/kit'
import { env } from 'cloudflare:workers'
import type { AgentServiceRpc } from '#shared/api/agent-service.js'
import type { ReviewerConfig } from './reviewer-auth.js'

export function agentService(): AgentServiceRpc {
  const service = env.AGENT_SERVICE
  if (!service) error(503, 'The agents Worker is not reachable')
  return service
}

export function accessSettings(): { teamDomain: string; audience: string } {
  return { teamDomain: env.ACCESS_TEAM_DOMAIN ?? '', audience: env.ACCESS_AUD ?? '' }
}

export function reviewerConfig(): ReviewerConfig {
  return {
    appId: env.REVIEWER_GITHUB_APP_ID ?? '',
    privateKey: env.REVIEWER_GITHUB_APP_PRIVATE_KEY?.trim() ?? '',
    repositoryIds: (env.REVIEWER_REPOSITORY_IDS ?? '')
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean),
    ...(env.REVIEWER_WORKFLOW_SHA ? { workflowSha: env.REVIEWER_WORKFLOW_SHA } : {}),
  }
}
