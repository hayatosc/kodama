import { fn } from 'storybook/test'
import { researchId, summary } from './fixtures.js'

const agent = {
  agentId: researchId,
  kind: 'working' as const,
  displayName: 'research',
  status: 'active' as const,
  desiredVersion: 1,
  appliedVersion: 1,
  createdAt: 1,
  updatedAt: 1,
}

export const workspaceRegistry = {
  agents: [agent],
  workspaces: [summary],
  operator: { email: 'operator@example.com' },
}
export const unreadCounts = fn(() => ({
  current: { [researchId]: 0 },
  refresh: fn(async () => undefined),
}))
export const missingSeedProviders = fn(() => ({
  current: [],
  refresh: fn(async () => undefined),
}))
export const createFirstAgent = fn(async () => undefined)
export const catalog = fn(() => ({
  current: {
    tools: [],
    models: [{ provider: 'meta', modelId: 'muse-ember-1.1', name: 'Muse Ember 1.1' }],
    mcpTools: {},
  },
  refresh: fn(async () => undefined),
}))
