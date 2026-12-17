/** The settings catalog matches the OAuth providers Pi 1.10.0 actually ships. @module */
import { expect, it } from 'vite-plus/test'
import { createAgentModels } from '../control-plane/models.ts'
import { listProviderCatalog } from './provider-catalog.ts'

it('lists every bundled subscription provider and still offers API keys without OpenAI', () => {
  const models = createAgentModels()
  const catalog = listProviderCatalog(models)
  expect(catalog.flatMap((entry) => (entry.oauth ? [entry.id] : [])).toSorted()).toEqual([
    'anthropic',
    'github-copilot',
    'google-ai-ultra',
    'kimi-coding',
    'meta',
    'openai',
    'openai-codex',
    'openrouter',
    'radius',
    'xai',
  ])
  for (const provider of models.getProviders()) {
    const entry = catalog.find((item) => item.id === provider.id)
    expect(entry?.apiKey).toBe(provider.auth.apiKey !== undefined)
    expect(Boolean(entry?.oauth)).toBe(Boolean(provider.auth.oauth))
  }
  expect(catalog.find((entry) => entry.id === 'openai')?.oauth?.flow).toBe('redirect')
  expect(catalog.find((entry) => entry.id === 'google-ai-ultra')?.oauth?.flow).toBe('client')
  expect(catalog.find((entry) => entry.id === 'anthropic')?.oauth?.flow).toBe('redirect')
  expect(catalog.find((entry) => entry.id === 'github-copilot')?.oauth?.flow).toBe('device')
  expect(catalog.find((entry) => entry.id === 'xai')?.oauth?.flow).toBe('device')
  expect(catalog.find((entry) => entry.id === 'google')?.oauth).toBeUndefined()
  expect(catalog.find((entry) => entry.id === 'groq')?.apiKey).toBe(true)
  expect(catalog.find((entry) => entry.id === 'openai')?.apiKey).toBe(true)
})
