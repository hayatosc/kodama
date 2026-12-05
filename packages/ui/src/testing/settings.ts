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

/** Credential IDs. */
export const credentialIds = {
  subscription: '019abf00-0000-7000-8000-0000000000c1',
  apiKey: '019abf00-0000-7000-8000-0000000000c2',
  expired: '019abf00-0000-7000-8000-0000000000c3',
  xai: '019abf00-0000-7000-8000-0000000000c4',
  revoked: '019abf00-0000-7000-8000-0000000000c5',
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
  credentials: { primary: { openai: credentialIds.subscription } },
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
  credential(credentialIds.subscription, 'oauth_subscription', 'active', 'a1b2', 20 * DAY, {
    lastRefreshedAt: at(2 * H),
    expiresAt: at(-6 * H),
  }),
  credential(credentialIds.apiKey, 'api_key', 'active', '9f3c', 12 * DAY),
  credential(credentialIds.xai, 'api_key', 'active', '77d0', 5 * DAY, { provider: 'xai' }),
  credential(credentialIds.expired, 'oauth_subscription', 'needs_reauth', 'e4d1', 60 * DAY, {
    refreshFailures: 3,
    lastRefreshFailureAt: at(6 * H),
    lastRefreshFailureCategory: 'rejected',
  }),
  credential(credentialIds.revoked, 'api_key', 'revoked', '0b6e', 90 * DAY),
]

/** Who each credential reaches, as `credentialCoverage` returns it. */
export function coverageOf(credentialId: string): CredentialCoverage {
  const found = credentialRows.find((row) => row.credentialId === credentialId)
  if (!found) throw new Error(`No mock credential ${credentialId}`)
  // The revoked key is still selected by one agent, which can only be unassigned from it.
  const selecting =
    credentialId === credentialIds.subscription
      ? [ids.kodama]
      : credentialId === credentialIds.revoked
        ? [ids.research]
        : []
  const granted =
    credentialId === credentialIds.subscription ? [ids.kodama, ids.research] : selecting
  return {
    credential: found,
    references: selecting.map((agentId) => ({
      agentId,
      credentialId,
      provider: found.provider,
      version: 3,
    })),
    agents: granted,
  }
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
      opId: `credential.put:${credentialIds.apiKey}`,
      at: at(12 * DAY),
      source: 'operator',
      action: 'credential.put',
      targetKind: 'system',
      targetId: credentialIds.apiKey,
      detail: { provider: 'openai', kind: 'api_key', fingerprint: '…9f3c' },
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
    unused_grant: 1,
    stuck_purge: 0,
    orphan_memory: 0,
    version_drift: 1,
  },
  findings: [
    {
      check: 'credential_status',
      agentId: ids.writer,
      credentialId: credentialIds.expired,
      detail: 'openai credential is needs_reauth',
      facts: { provider: 'openai', credentialStatus: 'needs_reauth' },
      action: 'reported',
    },
    {
      check: 'unused_grant',
      agentId: ids.clipper,
      credentialId: credentialIds.apiKey,
      detail: 'grant unused since 2026-10-24T02:30:00.000Z',
      facts: { unusedSince: Date.parse('2026-10-24T02:30:00.000Z') },
      action: 'removed',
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
