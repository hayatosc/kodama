import { ids } from '../workspace.js'
import { at, DAY, H } from './common.js'
import type { AgentSettings, AgentSummary, ConfigVersion } from '@kodama/agents/protocol'

function agent(
  agentId: string,
  displayName: string,
  slug: string | undefined,
  status: AgentSummary['status'],
  change: Partial<AgentSummary> = {},
): AgentSummary {
  return {
    agentId,
    kind: 'working',
    displayName,
    ...(slug === undefined ? {} : { slug }),
    status,
    desiredVersion: 3,
    appliedVersion: 3,
    pending: false,
    createdAt: at(40 * DAY),
    updatedAt: at(2 * H),
    ...change,
  }
}

export const agentRows: AgentSummary[] = [
  agent(ids.kodama, 'Kodama', 'assistant', 'active', { updatedAt: at(5 * 60_000) }),
  agent(ids.research, 'research', 'research', 'active', {
    desiredVersion: 2,
    appliedVersion: 1,
    pending: true,
  }),
  agent(ids.writer, 'writer', 'writer', 'paused', { updatedAt: at(26 * H) }),
  agent(ids.clipper, 'clipper', undefined, 'archived', { updatedAt: at(9 * DAY) }),
  agent(ids.mailer, 'old-bot', 'old-bot', 'deleting', {
    updatedAt: at(3 * DAY),
    purgeAfter: at(-4 * DAY),
  }),
  agent(ids.memory, 'メモ鳥', undefined, 'active', {
    kind: 'dedicated',
    desiredVersion: 1,
    appliedVersion: 1,
  }),
]

const settings: AgentSettings = {
  schemaVersion: 1,
  model: { provider: 'openai', modelId: 'gpt-6-luna' },
  systemPrompt: 'You are Kodama, a careful research assistant.',
  thinkingLevel: 'medium',
  tools: ['web_search', 'web_fetch', 'contact_agent', 'create_agent'],
  sharedSpaces: ['global'],
  memoryPolicy: { extract: true, remember: true },
  toolPolicy: { web_fetch: 'ask' },
}

export const history: ConfigVersion[] = [
  { version: 3, settings, source: 'operator', comment: 'web_fetch を確認に', createdAt: at(2 * H) },
  {
    version: 2,
    settings: { ...settings, toolPolicy: {} },
    source: 'system',
    createdAt: at(3 * DAY),
  },
  {
    version: 1,
    settings: { ...settings, tools: ['web_search', 'web_fetch'], toolPolicy: {} },
    source: 'system',
    comment: 'create',
    createdAt: at(40 * DAY),
  },
]
