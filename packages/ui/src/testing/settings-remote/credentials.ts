import { fn } from 'storybook/test'
import { coverageOf, credentialRows, scenario } from '../settings.js'
import { now } from '../workspace.js'
import { answer, read, readNow } from './common.js'
import type {
  CredentialMetadata,
  ProviderCatalog,
  ReviewedCredentialRevocation,
  SubscriptionLoginStart,
} from '@kodama/agents/protocol'

export const credentials = fn(() => read('credentials', () => scenario.credentials))

const providerCatalogValue: ProviderCatalog = {
  defaultProvider: 'openai',
  providers: [
    {
      id: 'anthropic',
      name: 'Anthropic',
      modelCount: 2,
      apiKey: true,
      oauth: {
        name: 'Anthropic (Claude Pro/Max)',
        subscription: true,
        label: 'Sign in with Claude',
        flow: 'redirect',
      },
    },
    {
      id: 'github-copilot',
      name: 'GitHub Copilot',
      modelCount: 2,
      apiKey: true,
      oauth: {
        name: 'GitHub Copilot',
        subscription: true,
        label: 'GitHub Copilot',
        flow: 'device',
      },
    },
    { id: 'google', name: 'Google', modelCount: 2, apiKey: true },
    {
      id: 'openai',
      name: 'OpenAI',
      modelCount: 4,
      apiKey: true,
      oauth: {
        name: 'OpenAI (ChatGPT subscription)',
        subscription: true,
        label: 'Sign in with ChatGPT',
        flow: 'redirect',
      },
      searchModels: [
        { modelId: 'gpt-5-mini', name: 'GPT-5 mini' },
        { modelId: 'gpt-5', name: 'GPT-5' },
      ],
      searchModel: null,
    },
    {
      id: 'xai',
      name: 'xAI',
      modelCount: 2,
      apiKey: true,
      oauth: {
        name: 'xAI (Grok/X subscription)',
        subscription: true,
        label: 'Sign in with SuperGrok',
        flow: 'device',
      },
    },
  ],
}

export const setProviderSearchModel = fn(
  (request: { provider: string; searchModel: string | null }) =>
    answer({ provider: request.provider, searchModel: request.searchModel }),
)

export const providerCatalog = fn(() => ({
  current: providerCatalogValue,
  error: undefined,
  loading: false,
  refresh: () => Promise.resolve(),
}))

export const credentialCoverage = (credentialId: string) =>
  read('credentialCoverage', () => coverageOf(credentialId))

export const readCoverage = (credentialId: string) =>
  readNow('credentialCoverage', () => coverageOf(credentialId))

export const readCredentials = fn(() => readNow('credentials', () => scenario.credentials))

export const registerCredential = fn(
  (request: {
    requestId: string
    provider: string
    expectedCredentialId: string | null
    secret: string
  }): Promise<CredentialMetadata> => {
    const template = credentialRows.find((row) => row.kind === 'api_key')
    if (!template) throw new Error('No mock API key')
    return answer({
      ...template,
      credentialId: crypto.randomUUID(),
      provider: request.provider,
      last4: request.secret.slice(-4),
      createdAt: now.getTime(),
    })
  },
)

export const startSubscriptionLogin = (request: { provider: string }) => {
  const expiresAt = now.getTime() + 15 * 60_000
  if (request.provider === 'anthropic')
    return answer({
      provider: request.provider,
      mode: 'redirect' as const,
      authorizationUrl: 'https://claude.ai/oauth/authorize',
      login: 'sealed-login',
      expiresAt,
      prompt: { type: 'manual_code' as const, message: '' },
    })
  if (request.provider === 'github-copilot')
    return answer({
      provider: request.provider,
      mode: 'prompt' as const,
      authorizationUrl: '',
      login: 'sealed-login',
      expiresAt,
      prompt: { type: 'text' as const, message: '' },
    })
  if (request.provider === 'xai')
    return answer({
      provider: request.provider,
      mode: 'device' as const,
      authorizationUrl: 'https://auth.x.ai/oauth2/device',
      userCode: 'ABCD-EFGH',
      login: 'sealed-login',
      expiresAt,
    })
  return answer({
    provider: request.provider,
    mode: 'redirect' as const,
    authorizationUrl:
      'https://auth.openai.com/api/accounts/authorize?client_id=dynamic_agent_client',
    login: 'sealed-login',
    expiresAt,
  })
}

export const finishSubscriptionLogin = fn(
  (_request: {
    login: string
    callbackUrl: string
    expectedCredentialId: string | null
  }): Promise<CredentialMetadata | SubscriptionLoginStart> => {
    const template = credentialRows.find((row) => row.kind === 'oauth_subscription')
    if (!template) throw new Error('No mock subscription')
    return answer({ ...template, credentialId: crypto.randomUUID(), createdAt: now.getTime() })
  },
)

export const revokeReviewedCredential = fn(
  ({
    credentialId,
    reviewedAgents,
  }: {
    credentialId: string
    reviewedAgents: string[]
  }): Promise<ReviewedCredentialRevocation> => {
    const affectedAgents = coverageOf(credentialId).agents
    const matches =
      JSON.stringify(affectedAgents.toSorted()) === JSON.stringify(reviewedAgents.toSorted())
    return answer({
      credentialId,
      status: matches ? 'revoked' : 'coverage_changed',
      affectedAgents,
    })
  },
)
