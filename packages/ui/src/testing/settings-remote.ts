import { fn } from 'storybook/test'
import {
  consistencyReport,
  coverageOf,
  credentialRows,
  history,
  mcpIds,
  savedAgents,
  scenario,
  usagePage,
  type SettingsRead,
} from './settings.js'
import { now } from './workspace.js'
import type { McpOAuthStart } from '#shared/lib/mcp.js'
import type {
  AgentPresetSummary,
  AgentSummary,
  AuditQuery,
  AvatarChoice,
  ConfigWriteResult,
  CredentialMetadata,
  ProviderCatalog,
  ReviewedCredentialRevocation,
  RollbackConfigRequest,
  SubscriptionLoginStart,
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
  return {
    get current() {
      return failed ? undefined : answer()
    },
    error: failed ? { message: 'agents Worker に届きませんでした (503)' } : undefined,
    loading: false,
    refresh: () => (failed ? Promise.reject(new Error('503')) : Promise.resolve()),
  }
}

function answer<T>(value: T): Promise<T> {
  return new Promise((resolve) => setTimeout(() => resolve(value), 400))
}

function agentOf(agentId: string): AgentSummary {
  const found =
    savedAgents.get(agentId) ?? scenario.agents.find((agent) => agent.agentId === agentId)
  if (!found) throw new Error(`No mock agent ${agentId}`)
  return found
}

const MOCK_PRESETS: AgentPresetSummary[] = [
  {
    id: 'agent-architect',
    version: 1,
    kind: 'working',
    displayName: 'たまご博士',
    avatar: { color: 'yellow', plumage: 'capped', accessory: 'mortarboard' },
    tagline: '巣箱のドクター',
    summary: '新しい小鳥を一緒に生み出して、巣箱のみんなを毎朝見守るエージェント博士。',
    highlights: ['対話で新エージェント作成', '平日の履歴パトロール', '週次の定期実行チェック'],
    scheduleSummaries: [
      '平日 8:44 にみんなの会話を見回って、改善のヒントがあるときだけそっと提案',
      '毎週月曜 8:49 に定期実行のムダや残回数をチェック、直すものがあるときだけお知らせ',
    ],
  },
  {
    id: 'memory-agent',
    version: 1,
    kind: 'dedicated',
    displayName: 'メモ鳥',
    tagline: '記憶の番人',
    summary: 'すべての小鳥の会話から大切な事実・手順・スキルを自動で抽出して整理します。',
    highlights: ['会話から自動で記憶を抽出', '重複を整理してスキル化', 'ワークスペースに常駐'],
    scheduleSummaries: [],
  },
]

export const adminAgents = fn((): Read<AgentSummary[]> =>
  read('adminAgents', () => {
    const mainId = scenario.agents[0]?.agentId
    return scenario.agents.map(({ agentId }) => ({
      ...agentOf(agentId),
      main: agentId === mainId,
      ...(agentId === mainId ? { mainGeneration: 1 } : {}),
    }))
  }),
)

export const mainAgentState = fn(() =>
  read('mainAgentState', () => ({
    ...(scenario.agents[0] === undefined ? {} : { agentId: scenario.agents[0].agentId }),
    generation: 1,
    updatedAt: now.getTime(),
  })),
)

export const setMainAgent = fn(
  async (request: { agentId: string; expectedAgentId?: string; expectedGeneration: number }) => ({
    agentId: request.agentId,
    generation: request.expectedGeneration + 1,
    updatedAt: now.getTime(),
  }),
)

export const agentPresets = fn(() => read('agentPresets', () => MOCK_PRESETS))

export const agentConfig = fn((agentId: string) =>
  read('agentConfig', () => {
    const agent = agentOf(agentId)
    const removed = agent.status === 'deleting' || agent.status === 'deleted'
    const [config] = history
    return {
      agent,
      config: removed ? undefined : config,
      history: removed ? [] : history,
    }
  }),
)

export const configHistoryPage = (request: { agentId: string; before: number }) =>
  read('configHistoryPage', () => history.filter((version) => version.version < request.before))

export const createAgent = fn(
  ({
    displayName,
    avatar,
  }: {
    requestId: string
    displayName: string
    avatar?: AvatarChoice
  }): Promise<AgentSummary> => {
    const template = scenario.agents[0]
    if (!template) throw new Error('No mock agent template')
    const created: AgentSummary = {
      ...template,
      agentId: crypto.randomUUID(),
      displayName,
      ...(avatar === undefined ? {} : { avatar }),
      status: 'active',
      desiredVersion: 1,
      appliedVersion: 1,
      pending: false,
      createdAt: now.getTime(),
      updatedAt: now.getTime(),
    }
    scenario.agents = [...scenario.agents, created]
    return answer(created)
  },
)

export const createAgentFromPreset = fn(
  ({
    presetId,
    displayName,
  }: {
    presetId: string
    displayName?: string
    timezone?: string
  }): Promise<AgentSummary> => {
    const preset = MOCK_PRESETS.find((item) => item.id === presetId) ?? MOCK_PRESETS[0]
    const template = scenario.agents[0]
    if (!template || !preset) throw new Error('No mock agent template')
    const created: AgentSummary = {
      ...template,
      agentId: crypto.randomUUID(),
      displayName: displayName ?? preset.displayName,
      status: 'active',
      desiredVersion: 1,
      appliedVersion: 1,
      pending: false,
      createdAt: now.getTime(),
      updatedAt: now.getTime(),
    }
    scenario.agents = [...scenario.agents, created]
    return answer(created)
  },
)

export const applyAgentPreset = fn(
  ({ agentId, presetId }: { agentId: string; presetId: string; timezone?: string }) => {
    const agent = agentOf(agentId)
    const nextVersion = agent.desiredVersion + 1
    const updated: AgentSummary = {
      ...agent,
      desiredVersion: nextVersion,
      appliedVersion: nextVersion,
      updatedAt: now.getTime(),
    }
    return answer({
      agent: updated,
      config: {
        version: nextVersion,
        apply: { state: 'applied' as const, appliedVersion: nextVersion },
      },
      skillsWritten: 3,
      schedulesSeeded: presetId ? 2 : 0,
    })
  },
)

export const renameAgent = fn(({ agentId, ...changes }: { agentId: string; displayName: string }) =>
  answer({ ...agentOf(agentId), ...changes }),
)

export const setAgentAvatar = fn(
  ({ agentId, avatar }: { agentId: string; avatar: AvatarChoice | null }) => {
    const { avatar: _, ...agent } = agentOf(agentId)
    const saved = { ...agent, ...(avatar && { avatar }), updatedAt: agent.updatedAt + 1 }
    savedAgents.set(agentId, saved)
    return answer(saved)
  },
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
      id: 'github-copilot',
      name: 'GitHub Copilot',
      modelCount: 2,
      apiKey: false,
      oauth: {
        name: 'GitHub Copilot',
        subscription: true,
        label: 'Sign in with GitHub',
        flow: 'device',
      },
    },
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

export const startSubscriptionLogin = fn(
  (request: { provider: string; enterpriseDomain?: string }): Promise<SubscriptionLoginStart> => {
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
        mode: 'device' as const,
        authorizationUrl: 'https://github.com/login/device',
        userCode: 'GHUB-1234',
        login: 'sealed-device-login',
        expiresAt,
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
  },
)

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

export const usage = fn((_request: UsageQuery) =>
  read('usage', () => usagePage(scenario.usageIncomplete)),
)

export const readUsagePage = fn((_request: UsageQuery & { cursor: string }) =>
  readNow('usage', () => usagePage(scenario.usageIncomplete)),
)

export const audit = fn((request: AuditQuery) =>
  read('audit', () => {
    if (Object.keys(request).length === 0) return scenario.audit
    const needle = request.search?.trim().toLocaleLowerCase()
    const entries = scenario.audit.entries.filter(
      (entry) =>
        (!request.targetId || entry.targetId === request.targetId) &&
        (!request.action || entry.action === request.action) &&
        (!request.source || entry.source === request.source) &&
        (request.from === undefined || entry.at >= request.from) &&
        (request.to === undefined || entry.at < request.to) &&
        (!needle ||
          [entry.action, entry.opId, entry.targetId, JSON.stringify(entry.detail)]
            .join(' ')
            .toLocaleLowerCase()
            .includes(needle)) &&
        (request.before === undefined || entry.seq < request.before),
    )
    return { entries, nextCursor: null }
  }),
)

export const consistency = fn(() => read('consistency', () => scenario.consistency))

export const runConsistency = fn(() => answer(consistencyReport))

export const mcpCatalog = fn(() =>
  read('mcpCatalog', () => ({
    servers: scenario.mcpServers,
    summaries: scenario.mcpSummaries,
    clientMetadata: scenario.mcpClientMetadata,
  })),
)

export const mcpServerDetail = fn((serverId: string) =>
  read('mcpServerDetail', () => {
    const found = scenario.mcpDetails[serverId]
    if (!found) throw new Error(`No mock MCP server ${serverId}`)
    return found
  }),
)

export const addMcpServer = fn((request: { name: string; endpoint: string }) => {
  const serverId = crypto.randomUUID()
  const server = {
    serverId,
    shortId: serverId.slice(-8),
    name: request.name,
    endpoint: request.endpoint,
    enabled: false,
    syncEnabled: false,
    syncCredentialId: null,
    syncVersion: 0,
    syncToolIdsJson: null,
    syncReadOnly: false,
    revision: 1,
    catalogDigest: null,
    catalogVersion: 0,
    inspectedAt: null,
    inspectionError: null,
    stale: false,
    iconDataUrl: null,
    createdAt: now.getTime(),
    updatedAt: now.getTime(),
  }
  scenario.mcpServers = [...scenario.mcpServers, server]
  return answer(server)
})

export const deleteMcpServer = fn(({ serverId }: { serverId: string }) =>
  answer({ serverId, status: 'deleted' as const }),
)
export const connectPublicMcpServer = fn(() =>
  answer({ credentialId: crypto.randomUUID(), status: 'active' as const, expiryKnown: false }),
)

export const updateMcpServer = fn(
  (request: { serverId: string; name?: string; endpoint?: string; enabled?: boolean }) => {
    const existing =
      scenario.mcpServers.find((item) => item.serverId === request.serverId) ??
      scenario.mcpDetails[request.serverId]?.server
    if (!existing) throw new Error(`No mock MCP server ${request.serverId}`)
    return answer({
      ...existing,
      ...(request.name !== undefined ? { name: request.name } : {}),
      ...(request.endpoint !== undefined ? { endpoint: request.endpoint } : {}),
      ...(request.enabled !== undefined ? { enabled: request.enabled } : {}),
      updatedAt: now.getTime(),
    })
  },
)

export const saveMcpBearer = fn((_request: { serverId: string; secret: string }) =>
  answer({
    credentialId: crypto.randomUUID(),
    status: 'active' as const,
    expiryKnown: false,
  }),
)

export const configureMcpClient = fn(
  (_request: {
    serverId: string
    issuer: string
    clientId: string
    method: 'none' | 'client_secret_basic' | 'client_secret_post'
    secret?: string
  }) => answer({ registrationId: crypto.randomUUID() }),
)

export const saveMcpInitialToken = fn(
  (_request: { serverId: string; issuer: string; registrationEndpoint: string; secret: string }) =>
    answer({ credentialId: crypto.randomUUID() }),
)

export const launchMcpAuthorization = fn<(url: string) => void>()

export const beginMcpOAuth = fn(
  (request: {
    serverId: string
    issuer?: string
    scope?: string
    initialTokenId?: string
    requestId?: string
  }): Promise<McpOAuthStart> => {
    const server =
      scenario.mcpServers.find((item) => item.serverId === request.serverId) ??
      scenario.mcpDetails[request.serverId]?.server
    const resource = server?.endpoint ?? 'https://mcp.linear.app/mcp'
    const issuer =
      request.issuer ||
      (resource.includes('github') ? 'https://github.com/login/oauth' : 'https://auth.linear.app')
    const clientId =
      scenario.mcpClientMetadata?.client_id ?? 'https://kodama.ishayato.net/oauth/mcp-client.json'
    const redirectUri =
      scenario.mcpClientMetadata?.redirect_uris[0] ??
      'https://kodama.ishayato.net/auth/mcp/callback'
    const scope = request.scope || 'read write'
    return answer({
      transactionId: mcpIds.completedTx,
      authorizationUrl: `${issuer}/authorize?client_id=${encodeURIComponent(clientId)}&state=storybook-oauth-state`,
      expiresAt: Date.now() + 600_000,
      consent: {
        serverId: request.serverId,
        resource,
        issuer,
        clientId,
        scope,
        redirectUri,
      },
    })
  },
)

export const cancelMcpOAuth = fn((_request: { authorizationUrl: string; issuer: string }) => {
  const result: { status: 'denied' | 'dismissed' } = { status: 'denied' }
  return answer(result)
})

export const attachMcpCredential = fn((request: { requestId: string; credentialId: string }) =>
  answer({
    status: 'completed' as const,
    requestId: request.requestId,
    credentialId: request.credentialId,
    discovery: 'discovered' as const,
  }),
)

export const syncMcpServer = fn(
  (request: {
    serverId: string
    credentialId?: string
    transactionId?: string
    discover?: boolean
    toolIds?: string[]
    readOnly?: boolean
    optIn?: boolean
  }) => {
    const detail = scenario.mcpDetails[request.serverId]
    if (!detail) throw new Error(`No mock MCP server ${request.serverId}`)
    const enabledToolIds =
      request.toolIds ??
      detail.tools.filter((tool) => !tool.rejection && tool.present).map((tool) => tool.toolId)
    const enabled =
      request.optIn || (request.discover !== false && detail.server.catalogDigest !== null)
        ? true
        : detail.server.enabled
    return answer({
      server: {
        ...detail.server,
        enabled,
        syncEnabled:
          request.optIn || request.toolIds !== undefined || request.readOnly !== undefined
            ? true
            : detail.server.syncEnabled,
        syncToolIdsJson:
          request.toolIds !== undefined
            ? JSON.stringify(request.toolIds)
            : detail.server.syncToolIdsJson,
        syncReadOnly: request.readOnly ?? detail.server.syncReadOnly,
        syncCredentialId: request.credentialId ?? detail.server.syncCredentialId,
        syncVersion: detail.server.syncVersion + 1,
        inspectedAt: now.getTime(),
        inspectionError: null,
        stale: false,
      },
      tools: detail.tools,
      enabledToolIds,
      committedAgents: 1,
      appliedAgents: 1,
      pendingAgents: 0,
      failedAgents: 0,
      assignedAgents: enabledToolIds.length > 0 ? 1 : 0,
      readOnly: request.readOnly ?? detail.readOnly,
    })
  },
)

export const disconnectMcpCredential = fn((_request: { serverId: string; credentialId: string }) =>
  answer({
    status: 'revoked' as const,
    externalRevocation: 'succeeded' as const,
  }),
)
