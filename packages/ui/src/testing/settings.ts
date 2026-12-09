/**
 * Mock data for the settings dialog's stories, in the shapes `AgentService` returns: registry
 * rows, configuration versions, credentials and their coverage, usage, audit, and the
 * consistency report. A story picks what the reads answer with {@link useSettings}. Never
 * imported by production code.
 *
 * @module
 */

import { ids, now } from './workspace.js'
import type {
  AgentSettings,
  AgentSummary,
  AuditPage,
  ConfigVersion,
  ConsistencyReport,
  CredentialCoverage,
  CredentialMetadata,
  UsageReport,
  UsageTotals,
} from '@kodama/agents/protocol'

const H = 3_600_000
const DAY = 24 * H
const at = (ago: number) => now.getTime() - ago

/** Credential IDs: each provider's credential, and an earlier openai one it replaced. */
export const credentialIds = {
  openai: '019abf00-0000-7000-8000-0000000000c1',
  anthropic: '019abf00-0000-7000-8000-0000000000c2',
  xai: '019abf00-0000-7000-8000-0000000000c4',
  replaced: '019abf00-0000-7000-8000-0000000000c5',
} as const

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

/** Every registry row, as `listAgents` returns them. */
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
  agent(ids.memory, 'Memory agent', undefined, 'active', {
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

/** An agent's versions, newest first, as `configHistory` returns them. */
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

function credential(
  credentialId: string,
  kind: CredentialMetadata['kind'],
  status: CredentialMetadata['status'],
  last4: string,
  ago: number,
  change: Partial<CredentialMetadata> = {},
): CredentialMetadata {
  return {
    credentialId,
    kind,
    provider: 'openai',
    status,
    revision: 1,
    fingerprint: credentialId.slice(-8),
    last4,
    createdAt: at(ago),
    lastUsedAt: status === 'active' ? at(3 * H) : null,
    expiresAt: null,
    lastRefreshedAt: null,
    refreshFailures: 0,
    lastRefreshFailureAt: null,
    lastRefreshFailureCategory: null,
    ...change,
  }
}

/** Every registered credential, as `listCredentials` returns them. */
export const credentialRows: CredentialMetadata[] = [
  credential(credentialIds.openai, 'oauth_subscription', 'active', '', 20 * DAY, {
    lastRefreshedAt: at(2 * H),
    expiresAt: at(-6 * H),
  }),
  credential(credentialIds.anthropic, 'api_key', 'active', '9f3c', 12 * DAY, {
    provider: 'anthropic',
    lastUsedAt: null,
  }),
  credential(credentialIds.xai, 'api_key', 'active', '77d0', 5 * DAY, { provider: 'xai' }),
  credential(credentialIds.replaced, 'api_key', 'revoked', '0b6e', 90 * DAY),
]

/** The credentials after the openai login stopped refreshing. */
export const reauthCredentialRows: CredentialMetadata[] = credentialRows.map((row) =>
  row.credentialId === credentialIds.openai
    ? {
        ...row,
        status: 'needs_reauth',
        lastUsedAt: at(2 * DAY),
        refreshFailures: 3,
        lastRefreshFailureAt: at(6 * H),
        lastRefreshFailureCategory: 'rejected',
      }
    : row,
)

/** The agents whose model uses each credential's provider, as `credentialCoverage` returns it. */
export function coverageOf(credentialId: string): CredentialCoverage {
  const found = scenario.credentials.find((row) => row.credentialId === credentialId)
  if (!found) throw new Error(`No mock credential ${credentialId}`)
  const agents =
    found.status === 'revoked'
      ? []
      : found.provider === 'openai'
        ? [ids.kodama, ids.research, ids.writer]
        : found.provider === 'xai'
          ? [ids.clipper]
          : []
  return { credential: found, agents }
}

function totals(attempts: number, tokens: number, payAsYouGo: number): UsageTotals {
  return {
    attempts,
    input: Math.round(tokens * 0.7),
    output: Math.round(tokens * 0.3),
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: tokens,
    reasoning: 0,
    cacheWrite1h: 0,
    reasoningReported: 0,
    cacheWrite1hReported: 0,
    payAsYouGoCatalogCostUsd: payAsYouGo,
    subscriptionApiEquivalentUsd: payAsYouGo === 0 ? tokens / 400_000 : 0,
    unattributedCatalogCostUsd: 0,
  }
}

const zero = totals(0, 0, 0)

/** One page of daily usage, as `usage` returns it. */
export function usagePage(incomplete: boolean): UsageReport {
  return {
    groups: [
      ['2026-11-24', 42, 180_000, 0],
      ['2026-11-23', 31, 122_400, 0.84],
      ['2026-11-22', 8, 20_000, 0.12],
    ].map(([day, attempts, tokens, cost]) => ({
      key: JSON.stringify([day]),
      attempts: Number(attempts),
      failed: day === '2026-11-23' ? 2 : 0,
      rateLimited: 0,
      unknown: 0,
      notApplicable: 0,
      reported: totals(Number(attempts), Number(tokens), Number(cost)),
      partial: zero,
    })),
    nextCursor: null,
    freshness: {
      sources: 4,
      pendingSources: incomplete ? 1 : 0,
      oldestCheckedAt: at(incomplete ? 30 * H : 2 * H),
      checkedAt: at(5 * 60_000),
      incomplete,
    },
  }
}

/** The newest audit rows, as `audit` returns them. */
export const auditPage: AuditPage = {
  entries: [
    {
      seq: 41,
      opId: 'config.update:1',
      at: at(2 * H),
      source: 'operator',
      action: 'config.update',
      targetKind: 'agent',
      targetId: ids.kodama,
      detail: { version: 3, comment: 'web_fetch を確認に' },
    },
    {
      seq: 40,
      opId: 'agent.create:chat-1',
      at: at(26 * H),
      source: 'system',
      action: 'agent.create',
      targetKind: 'agent',
      targetId: ids.research,
      detail: { displayName: 'research', slug: 'research', createdBy: ids.kodama },
    },
    {
      seq: 39,
      opId: 'agent.pause:1',
      at: at(27 * H),
      source: 'operator',
      action: 'agent.pause',
      targetKind: 'agent',
      targetId: ids.writer,
      detail: {},
    },
    {
      seq: 38,
      opId: `credential.put:${credentialIds.anthropic}`,
      at: at(12 * DAY),
      source: 'operator',
      action: 'credential.put',
      targetKind: 'system',
      targetId: credentialIds.anthropic,
      detail: { provider: 'anthropic', kind: 'api_key', fingerprint: '…9f3c' },
    },
  ],
  nextCursor: 38,
}

/** The latest consistency run, as `consistencyReport` returns it. */
export const consistencyReport: ConsistencyReport = {
  startedAt: at(7 * H),
  finishedAt: at(7 * H - 40_000),
  complete: true,
  failed: [],
  counts: {
    credential_status: 1,
    coverage: 0,
    stuck_purge: 0,
    orphan_memory: 0,
    version_drift: 1,
  },
  findings: [
    {
      check: 'credential_status',
      agentId: ids.writer,
      credentialId: credentialIds.openai,
      detail: 'openai credential is needs_reauth',
      facts: { provider: 'openai', credentialStatus: 'needs_reauth' },
      action: 'reported',
    },
    {
      check: 'version_drift',
      agentId: ids.research,
      detail: 'applied 1 of 2; after re-push 2',
      facts: {
        appliedVersion: 1,
        currentVersion: 2,
        repush: { state: 'applied', appliedVersion: 2 },
      },
      action: 'repushed',
    },
  ],
}

/** The reads the dialog makes, by the remote function's name. */
export type SettingsRead =
  | 'adminAgents'
  | 'agentConfig'
  | 'configHistoryPage'
  | 'credentials'
  | 'credentialCoverage'
  | 'usage'
  | 'audit'
  | 'consistency'

/** What the mock reads answer with in the current story. */
export interface SettingsScenario {
  agents: AgentSummary[]
  credentials: CredentialMetadata[]
  /** Usage pages report that some agents are not counted yet. */
  usageIncomplete: boolean
  audit: AuditPage
  /** `null` when no run has finished yet, as the server answers. */
  consistency: ConsistencyReport | null
  /** Reads that fail with the server's message. */
  failing: SettingsRead[]
}

const initial: SettingsScenario = {
  agents: agentRows,
  credentials: credentialRows,
  usageIncomplete: false,
  audit: auditPage,
  consistency: consistencyReport,
  failing: [],
}

/** The scenario the mock reads answer with; a story sets it with {@link useSettings}. */
export const scenario: SettingsScenario = { ...initial }

/** Answer the reads with the default data, changed by `change`, for the next story. */
export function useSettings(change: Partial<SettingsScenario> = {}): void {
  Object.assign(scenario, initial, change)
}

/**
 * What a remote command throws when `AgentService` refused it: SvelteKit's `HttpError` shape with
 * a 400, so the page knows nothing was stored. A plain `Error` stands for a lost answer instead.
 */
export function refusal(message: string): { status: 400; body: { message: string } } {
  return { status: 400, body: { message } }
}
