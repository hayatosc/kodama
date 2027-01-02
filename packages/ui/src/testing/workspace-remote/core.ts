import { fn } from 'storybook/test'
import { researchId } from './fixtures.js'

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
