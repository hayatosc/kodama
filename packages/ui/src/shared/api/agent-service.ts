import type { AgentServiceRpc } from '@kodama/agents/protocol'

export type { AgentServiceRpc }

export interface UiEnv {
  AGENT_SERVICE: AgentServiceRpc
  ACCESS_TEAM_DOMAIN: string
  ACCESS_AUD: string
  REVIEWER_REPOSITORY_IDS?: string
  REVIEWER_GITHUB_APP_ID?: string
  REVIEWER_GITHUB_APP_PRIVATE_KEY?: string
}
