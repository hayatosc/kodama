import { fn } from 'storybook/test'
import {
  consistencyReport,
  coverageOf,
  credentialRows,
  history,
  scenario,
  usagePage,
  type SettingsRead,
} from './settings.js'
import { now } from './workspace.js'
import type {
  AgentSummary,
  ConfigWriteResult,
  CredentialMetadata,
  ProviderCatalog,
  ReviewedCredentialRevocation,
  RollbackConfigRequest,
  UsageQuery,
} from '@kodama/agents/protocol'

interface Read<T> {
  readonly current: T | undefined
  readonly error: { message: string } | undefined
  readonly loading: boolean
  refresh(): Promise<void>
}

function read<T>(name: SettingsRead, answer: () => T): Read<T> {
  const failed = scenario.failing.includes(name)
  const current = failed ? undefined : answer()
  return {
    current,
    error: failed ? { message: 'agents Worker に届きませんでした (503)' } : undefined,
    loading: false,
    refresh: () => (failed ? Promise.reject(new Error('503')) : Promise.resolve()),
  }
}

function answer<T>(value: T): Promise<T> {
  return new Promise((resolve) => setTimeout(() => resolve(value), 400))
}

function agentOf(agentId: string): AgentSummary {
  const found = scenario.agents.find((agent) => agent.agentId === agentId)
  if (!found) throw new Error(`No mock agent ${agentId}`)
  return found
}

export const adminAgents = fn(() => read('adminAgents', () => scenario.agents))

export const agentConfig = fn((agentId: string) =>
  read('agentConfig', () => {
    const agent = agentOf(agentId)
    const removed = agent.status === 'deleting' || agent.status === 'deleted'
    const [config] = history
    return { agent, config: removed ? undefined : config, history: removed ? [] : history }
  }),
)

export const configHistoryPage = (request: { agentId: string; before: number }) =>
  read('configHistoryPage', () => history.filter((version) => version.version < request.before))

export const renameAgent = fn(
  ({ agentId, ...changes }: { agentId: string; displayName?: string; slug?: string }) =>
    answer({ ...agentOf(agentId), ...changes }),
)

export const moveAgent = fn(
  (request: { agentId: string; action: 'pause' | 'resume' | 'archive' | 'restore' | 'delete' }) => {
    const status = {
      pause: 'paused',
      resume: 'active',
      archive: 'archived',
      restore: 'active',
      delete: 'deleting',
    } as const
    return answer({
      ...agentOf(request.agentId),
      status: status[request.action],
      updatedAt: now.getTime(),
    })
  },
)

function stored({ expectedVersion }: { expectedVersion: number }): Promise<ConfigWriteResult> {
  const version = expectedVersion + 1
  return answer({ version, apply: { state: 'applied', appliedVersion: version } })
}

export const writeConfig = fn(
  (request: {
    agentId: string
    expectedVersion: number
    requestId: string
    settingsJson: string
    comment?: string
  }) => stored(request),
)

export const rollbackConfig = fn((request: RollbackConfigRequest & { agentId: string }) =>
  stored(request),
)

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

export const providerCatalog = fn(() => ({
  current: providerCatalogValue,
  error: undefined,
  loading: false,
  refresh: () => Promise.resolve(),
}))

export const probeCredential = fn((provider: string) =>
  answer({ provider, source: 'stored credential' }),
)

export const credentialCoverage = (credentialId: string) =>
  read('credentialCoverage', () => coverageOf(credentialId))

function readNow<T>(name: SettingsRead, value: () => T): Promise<T> {
  if (scenario.failing.includes(name))
    return Promise.reject(new Error('agents Worker に届きませんでした (503)'))
  return answer(value())
}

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
      mode: 'prompt' as const,
      authorizationUrl: '',
      login: 'sealed-login',
      expiresAt,
      prompt: {
        type: 'select' as const,
        message: 'Select Anthropic login method:',
        options: [
          { id: 'browser', label: 'Browser login (default)' },
          { id: 'copy_code', label: 'Copy code login (headless)' },
        ],
      },
    })
  if (request.provider === 'xai' || request.provider === 'github-copilot')
    return answer({
      provider: request.provider,
      mode: 'device' as const,
      authorizationUrl: 'https://github.com/login/device',
      userCode: 'ABCD-EFGH',
      login: 'sealed-login',
      expiresAt,
      progress: 'Waiting for authorization',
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
  }): Promise<CredentialMetadata> => {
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

export const usage = fn((_request: UsageQuery) =>
  read('usage', () => usagePage(scenario.usageIncomplete)),
)

export const readUsagePage = fn((_request: UsageQuery & { cursor: string }) =>
  readNow('usage', () => usagePage(scenario.usageIncomplete)),
)

export const audit = fn((_request: { before?: number }) => read('audit', () => scenario.audit))

export const consistency = fn(() => read('consistency', () => scenario.consistency))

export const runConsistency = fn(() => answer(consistencyReport))
