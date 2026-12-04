import { describe, expect, it } from 'vite-plus/test'
import {
  auditDetail,
  auditTarget,
  confirms,
  credentialActions,
  credentialName,
  credentialNumbers,
  credentialTargets,
  currentChoice,
  defaultUsageRange,
  findingWords,
  formatTime,
  formatUsd,
  usageAmount,
  usageFreshness,
  isCallbackAddress,
  isSlug,
  loginFailure,
  latestOnly,
  movesOf,
  namesOf,
  olderHistoryBefore,
  olderHistoryCursors,
  HISTORY_PAGE,
  PROVIDER_PATTERN,
  requestIds,
  revokeImpact,
  SLUG_PATTERN,
  usageLabel,
} from './admin.js'
import type { AgentSummary, ConsistencyFinding, UsageTotals } from '@kodama/agents/protocol'

describe('movesOf', () => {
  const other = { agentId: 'other', kind: 'working', status: 'active' } as const
  const row = (status: AgentSummary['status'], kind: AgentSummary['kind'] = 'working') => ({
    agentId: 'agent',
    kind,
    status,
  })

  it('offers the moves each state allows, and none for dedicated or deleted agents', () => {
    const moves = (agent: ReturnType<typeof row>) => movesOf(agent, [agent, other])
    expect(moves(row('active'))).toEqual(['pause', 'archive', 'delete'])
    expect(moves(row('paused'))).toEqual(['resume', 'archive', 'delete'])
    expect(moves(row('pausing'))).toEqual(['resume'])
    expect(moves(row('archived'))).toEqual(['restore', 'delete'])
    expect(moves(row('deleting'))).toEqual([])
    expect(moves(row('active', 'dedicated'))).toEqual([])
    expect(confirms('delete')).toBe(true)
    expect(confirms('pause')).toBe(false)
  })

  it('does not offer to delete the last working agent', () => {
    const agent = row('active')
    expect(movesOf(agent, [agent])).toEqual(['pause', 'archive'])
    expect(movesOf(agent, [agent, { ...other, status: 'deleting' }])).toEqual(['pause', 'archive'])
    expect(movesOf(agent, [agent, { ...other, kind: 'dedicated' }])).toEqual(['pause', 'archive'])
    expect(movesOf(agent, [agent, { ...other, status: 'archived' }])).toContain('delete')
    expect(movesOf(agent, undefined)).toEqual(['pause', 'archive'])
  })
})

describe('credentials', () => {
  it('takes only the address ChatGPT sent the browser to', () => {
    expect(isCallbackAddress(' http://127.0.0.1:1455/auth/callback?code=a&state=b ')).toBe(true)
    expect(isCallbackAddress('http://localhost:1455/auth/callback?code=a')).toBe(false)
    expect(isCallbackAddress('code=a')).toBe(false)
  })

  it('words a failed sign-in, and passes other reasons on', () => {
    expect(loginFailure('credential_login: expired')).toContain('期限が切れました')
    expect(loginFailure('credential_login: in_progress')).toContain('処理中')
    expect(loginFailure('credential_login: sign_in_again')).toContain('最初からログインし直して')
    expect(loginFailure('credential_login: network')).toContain('最初からログインし直して')
    expect(loginFailure('credential_login: token_rejected_400_invalid_grant')).toContain(
      '400_invalid_grant',
    )
    expect(loginFailure('credential_login: something_new')).toBe('credential_login: something_new')
    expect(loginFailure('credential_unavailable: operation failed')).toBe(
      'credential_unavailable: operation failed',
    )
  })
})

describe('credentialActions', () => {
  it('still unassigns a revoked credential, after which it can only be unassigned', () => {
    expect(credentialActions('active')).toEqual({ assign: true, unassign: true, revoke: true })
    expect(credentialActions('needs_reauth')).toEqual({
      assign: false,
      unassign: true,
      revoke: true,
    })
    expect(credentialActions('revoked')).toEqual({ assign: false, unassign: true, revoke: false })
  })
})

describe('olderHistoryBefore', () => {
  it('reads past a full page from its oldest version and stops after a short one', () => {
    const full = Array.from({ length: HISTORY_PAGE }, (_, index) => ({ version: 120 - index }))
    expect(olderHistoryBefore(full)).toBe(71)
    expect(olderHistoryBefore(full.slice(1))).toBeUndefined()
    expect(olderHistoryBefore([])).toBeUndefined()
  })

  it('stops at a full page that ends at version 1', () => {
    const last = Array.from({ length: HISTORY_PAGE }, (_, index) => ({ version: 50 - index }))
    expect(olderHistoryBefore(last)).toBeUndefined()
  })
})

describe('olderHistoryCursors', () => {
  const versions = (from: number, to: number) =>
    Array.from({ length: from - to + 1 }, (_, index) => ({ version: from - index }))
  // The server's pages: up to HISTORY_PAGE versions below `before`.
  const read = (before: number) => versions(before - 1, Math.max(1, before - HISTORY_PAGE))

  it('keeps every version once a new one moves the first page on', () => {
    expect(olderHistoryCursors(versions(100, 51), read, 2)).toEqual([51])
    const moved = versions(101, 52)
    const cursors = olderHistoryCursors(moved, read, 2)
    expect(cursors).toEqual([52, 2])
    const shown = [...moved, ...cursors.flatMap(read)].map((each) => each.version)
    expect(shown).toEqual(versions(101, 1).map((each) => each.version))
  })

  it('opens no page that has not been read yet', () => {
    expect(olderHistoryCursors(versions(100, 51), () => undefined, 3)).toEqual([51])
  })
})

describe('formatting', () => {
  it('writes times, amounts, ranges, and usage keys', () => {
    expect(formatTime(null)).toBe('—')
    expect(formatTime(new Date(2026, 11, 2, 9, 5).getTime())).toBe('2026-12-02 09:05')
    expect(formatUsd(1.234)).toBe('$1.23')
    expect(formatUsd(0.0012)).toBe('$0.0012')
    expect(defaultUsageRange(new Date(Date.UTC(2026, 11, 2, 12)))).toEqual({
      from: '2026-11-03',
      to: '2026-12-03',
    })
    const names = new Map([['agent-1', 'Kodama']])
    expect(usageLabel({ key: '["agent-1"]' }, names)).toBe('Kodama')
    expect(usageLabel({ key: '["2026-12-01",null]' }, names)).toBe('2026-12-01 / （なし）')
    expect(usageLabel({ key: 'raw' }, names)).toBe('raw')
  })
})

describe('usageAmount', () => {
  const totals = (attempts: number, totalTokens: number): UsageTotals => ({
    attempts,
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens,
    reasoning: 0,
    cacheWrite1h: 0,
    reasoningReported: 0,
    cacheWrite1hReported: 0,
    payAsYouGoCatalogCostUsd: 0,
    subscriptionApiEquivalentUsd: 0,
    unattributedCatalogCostUsd: 0,
  })
  const tokens = (group: { unknown: number; reported: UsageTotals; partial: UsageTotals }) =>
    usageAmount(group, (value) => value.totalTokens, String)

  it('never shows usage nothing reported as a measured zero', () => {
    expect(tokens({ unknown: 2, reported: totals(0, 0), partial: totals(0, 0) })).toBe('不明')
    expect(
      usageAmount(
        { unknown: 2, reported: totals(0, 0), partial: totals(0, 0) },
        (value) => value.payAsYouGoCatalogCostUsd,
        formatUsd,
      ),
    ).toBe('不明')
  })

  it('marks a total with partial or unknown attempts as a lower bound', () => {
    expect(tokens({ unknown: 0, reported: totals(3, 900), partial: totals(0, 0) })).toBe('900')
    expect(tokens({ unknown: 0, reported: totals(3, 900), partial: totals(1, 40) })).toBe(
      '940 以上',
    )
    expect(tokens({ unknown: 1, reported: totals(3, 900), partial: totals(0, 0) })).toBe('900 以上')
  })
})

describe('slugs', () => {
  it('accepts what AgentService accepts', () => {
    // UUID-shaped but not a valid UUID (version 0), so AgentService accepts it.
    for (const slug of [
      'research',
      '123-bot',
      '9lives',
      'a'.repeat(48),
      '00000000-0000-0000-0000-000000000001',
    ])
      expect(isSlug(slug)).toBe(true)
    for (const slug of [
      '',
      'Upper',
      'a'.repeat(49),
      'under_score',
      '019abf00-0000-7000-8000-000000000001',
      '00000000-0000-0000-0000-000000000000',
    ])
      expect(isSlug(slug)).toBe(false)
  })

  it('writes patterns browsers can compile, as they do with the v flag', () => {
    const html = (pattern: string) => new RegExp(`^(?:${pattern})$`, 'v')
    expect(html(SLUG_PATTERN).test('123-bot')).toBe(true)
    expect(html(SLUG_PATTERN).test('a'.repeat(49))).toBe(false)
    expect(html(PROVIDER_PATTERN).test('openai')).toBe(true)
  })
})

describe('currentChoice', () => {
  it('keeps a choice still offered, defaults when none was made, and drops a vanished one', () => {
    expect(currentChoice(['a', 'b'], 'b')).toBe('b')
    expect(currentChoice(['a', 'b'], undefined)).toBe('a')
    expect(currentChoice(['b'], 'a')).toBeUndefined()
    expect(currentChoice([], undefined)).toBeUndefined()
  })
})

describe('requestIds', () => {
  it('reuses the ID while the same inputs are retried, and not after a success', () => {
    let next = 0
    const ids = requestIds(() => `id-${++next}`)
    expect(ids.for({ name: 'a' })).toBe('id-1')
    expect(ids.for({ name: 'a' })).toBe('id-1')
    expect(ids.for({ name: 'b' })).toBe('id-2')
    ids.done()
    expect(ids.for({ name: 'b' })).toBe('id-3')
  })
})

describe('credentialNumbers', () => {
  it("numbers each provider's credentials in the order they were registered", () => {
    const row = (credentialId: string, provider: string, createdAt: number) => ({
      credentialId,
      provider,
      createdAt,
    })
    const numbers = credentialNumbers([
      row('019abf00-0000-7000-8000-0000000000c3', 'openai', 30),
      row('019abf00-0000-7000-8000-0000000000c1', 'openai', 10),
      row('019abf00-0000-7000-8000-0000000000c4', 'xai', 20),
      // Registered in the same millisecond as the first: the ID orders them.
      row('019abf00-0000-7000-8000-0000000000c2', 'openai', 10),
    ])
    expect(Object.fromEntries(numbers)).toEqual({
      '019abf00-0000-7000-8000-0000000000c1': 1,
      '019abf00-0000-7000-8000-0000000000c2': 2,
      '019abf00-0000-7000-8000-0000000000c3': 3,
      '019abf00-0000-7000-8000-0000000000c4': 1,
    })
  })

  it('names a credential by its number and the end of its key', () => {
    expect(credentialName({ provider: 'openai', last4: 'a1b2' }, 2)).toBe('openai 2（…a1b2）')
    expect(credentialName({ provider: 'openai', last4: '' }, 1)).toBe('openai 1')
  })
})

describe('auditDetail', () => {
  const agentId = '019abf00-0000-7000-8000-000000000001'
  const credentialId = '019abf00-0000-7000-8000-0000000000c1'
  const unknownId = '019abf00-0000-7000-8000-0000000000ff'
  const name = namesOf(
    [{ agentId, displayName: 'Kodama' }],
    [{ credentialId, provider: 'openai', last4: 'a1b2', createdAt: 1 }],
  )

  it('writes times as times and lists as lists', () => {
    const at = new Date(2026, 11, 6, 23, 17).getTime()
    expect(auditDetail({ from: 'active', to: 'deleting', purgeAfter: at }, name)).toBe(
      'from: active  to: deleting  purgeAfter: 2026-12-06 23:17',
    )
    expect(auditDetail({ agents: ['a', 'b'], version: 3 }, name)).toBe('agents: a, b  version: 3')
  })

  it('shortens a key fingerprint to its end', () => {
    expect(auditDetail({ fingerprint: 'ba56fa38402ae790b0d334a1480e4fda' }, name)).toBe(
      'fingerprint: …480e4fda',
    )
  })

  it('names known IDs and leaves out the others', () => {
    expect(
      auditDetail({ credentialId, agents: [agentId, unknownId], serverId: unknownId }, name),
    ).toBe('credentialId: openai 1（…a1b2）  agents: Kodama')
    expect(auditTarget({ action: 'agent.pause', targetId: agentId }, name)).toBe('Kodama')
    expect(auditTarget({ action: 'mcp.discover', targetId: unknownId }, name)).toBe('MCP サーバー')
    expect(auditTarget({ action: 'consistency.check', targetId: 'consistency' }, name)).toBe(
      'consistency',
    )
  })
})

describe('revokeImpact', () => {
  const ref = (agentId: string) => ({ agentId, credentialId: 'k', provider: 'openai', version: 2 })
  const coverage = { references: [ref('a'), ref('a')], agents: ['a', 'b', 'c', 'd'] }

  it('names the selecting agents and the granted ones that may still run an older version', () => {
    expect(
      revokeImpact(coverage, [
        { agentId: 'a', pending: false },
        { agentId: 'b', pending: true },
        { agentId: 'c', pending: false },
        { agentId: 'd', pending: false },
      ]),
    ).toEqual({
      selecting: ['a'],
      maybe: ['b'],
      pendingUnknown: false,
      reviewed: { references: ['a'], grants: ['a', 'b', 'c', 'd'], pending: ['b'] },
    })
  })

  it('counts a granted agent missing from a stale list as possibly affected', () => {
    expect(
      revokeImpact(coverage, [
        { agentId: 'a', pending: false },
        { agentId: 'c', pending: false },
      ]).maybe,
    ).toEqual(['b', 'd'])
  })

  it('counts every other granted agent when the agent list could not be read', () => {
    expect(revokeImpact(coverage, undefined)).toMatchObject({
      maybe: ['b', 'c', 'd'],
      pendingUnknown: true,
    })
  })
})

describe('latestOnly', () => {
  it('lets only the latest of overlapping reads apply, in any finishing order', () => {
    const reads = latestOnly()
    const first = reads.start()
    const second = reads.start()
    // The first read finishing after the second opening must not apply.
    expect(reads.isLatest(first)).toBe(false)
    expect(reads.isLatest(second)).toBe(true)
  })
})

describe('usageFreshness', () => {
  const page = (pendingSources: number, oldestCheckedAt: number | null) => ({
    groups: [],
    nextCursor: null,
    freshness: {
      sources: 3,
      pendingSources,
      oldestCheckedAt,
      checkedAt: 100,
      incomplete: pendingSources > 0,
    },
  })

  it('warns when any loaded page is incomplete, not only the first', () => {
    expect(usageFreshness([page(0, 50), undefined, page(2, 40), page(1, 10)])).toEqual({
      sources: 3,
      pendingSources: 2,
      oldestCheckedAt: 10,
      checkedAt: 100,
      incomplete: true,
    })
    expect(usageFreshness([page(0, 50), page(0, 60)])).toBeUndefined()
  })
})

describe('credentialTargets', () => {
  const agents = [{ agentId: 'a' }, { agentId: 'b' }, { agentId: 'c' }]

  it('offers a revoked credential only to the agents that select it or hold its grant', () => {
    const coverage = {
      references: [{ agentId: 'a', credentialId: 'k', provider: 'openai', version: 3 }],
      agents: ['b'],
    }
    expect(credentialTargets(agents, false, coverage)).toEqual([{ agentId: 'a' }, { agentId: 'b' }])
    expect(credentialTargets(agents, false, { references: [], agents: [] })).toEqual([])
    expect(credentialTargets(agents, false, undefined)).toBeUndefined()
    expect(credentialTargets(agents, true, undefined)).toEqual(agents)
  })

  it('names no targets until the agent list is read, even with the holders read', () => {
    const coverage = { references: [], agents: ['a'] }
    expect(credentialTargets(undefined, false, coverage)).toBeUndefined()
    expect(credentialTargets(undefined, true, undefined)).toBeUndefined()
  })
})

describe('findingWords', () => {
  const name = (id: string) => (id === 'key' ? 'openai（…9f3c）' : undefined)
  const finding = (
    check: ConsistencyFinding['check'],
    facts: ConsistencyFinding['facts'],
    detail = 'server text',
  ): ConsistencyFinding => ({
    check,
    agentId: 'a',
    credentialId: 'key',
    detail,
    facts,
    action: 'reported',
  })

  it('words a credential that is revoked or needs logging in again by its name', () => {
    expect(findingWords(finding('credential_status', { credentialStatus: 'revoked' }), name)).toBe(
      'openai（…9f3c）が失効しています',
    )
    expect(
      findingWords(finding('credential_status', { credentialStatus: 'needs_reauth' }), name),
    ).toBe('openai（…9f3c）は再ログインが必要です')
  })

  it('names the provider an agent has no credential for', () => {
    expect(findingWords(finding('coverage', { provider: 'anthropic' }), name)).toBe(
      'anthropic の認証情報がありません',
    )
    expect(findingWords(finding('coverage', {}), name)).toBe(
      'モデルのプロバイダーの認証情報がありません',
    )
  })

  it('says how far a stuck purge got and what holds it back', () => {
    expect(
      findingWords(finding('stuck_purge', { purgeFrom: 'management', purgeTo: 'deleted' }), name),
    ).toBe('設定と権限の削除から再開し、削除を終えました')
    expect(
      findingWords(
        finding('stuck_purge', { purgeFrom: 'object', purgeTo: 'object', heldBy: 'usage' }),
        name,
      ),
    ).toBe('終わっていない実行があるため、使用量の取り込みで止まっています')
    expect(
      findingWords(
        finding('stuck_purge', {
          purgeFrom: 'management',
          purgeTo: 'memory',
          heldBy: 'memory_job',
        }),
        name,
      ),
    ).toBe('記憶の削除に進みました。記憶の処理が実行中のため、続きを待っています')
    expect(
      findingWords(finding('stuck_purge', { purgeFrom: 'management', purgeTo: 'archive' }), name),
    ).toBe('設定と権限の削除から再開し、履歴とファイルの削除に進みました')
    expect(
      findingWords(finding('stuck_purge', { purgeFrom: 'archive', purgeTo: 'archive' }), name),
    ).toBe('履歴とファイルの削除を再開しました。続きは次の削除処理で進めます')
    expect(
      findingWords(finding('stuck_purge', { purgeFrom: 'memory', failure: 'Error' }), name),
    ).toBe('記憶の削除で止まっていて、再開できませんでした（Error）')
  })

  it('tells a re-push that applied from one that did not', () => {
    const versions = { appliedVersion: 1, currentVersion: 2 }
    expect(
      findingWords(
        finding('version_drift', { ...versions, repush: { state: 'applied', appliedVersion: 2 } }),
        name,
      ),
    ).toBe('バージョン 2 を適用し直しました')
    expect(
      findingWords(
        finding('version_drift', { ...versions, repush: { state: 'pending', appliedVersion: 1 } }),
        name,
      ),
    ).toBe('バージョン 2 は、エージェントの処理が終わってから適用されます')
    expect(
      findingWords(
        finding('version_drift', { ...versions, repush: { state: 'failed', appliedVersion: 1 } }),
        name,
      ),
    ).toBe('バージョン 2 を適用できませんでした。適用済みはバージョン 1 です')
  })

  it('keeps the server text of a finding stored before findings had facts', () => {
    expect(
      findingWords(finding('orphan_memory', undefined, 'memory of a deleted agent'), name),
    ).toBe('memory of a deleted agent')
  })
})
