import { ids } from '../workspace.js'
import { at, DAY, H } from './common.js'
import { credentialIds } from './credentials.js'
import type {
  AuditPage,
  ConsistencyReport,
  UsageReport,
  UsageTotals,
} from '@kodama/agents/protocol'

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
