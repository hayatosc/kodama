import { describe, expect, it } from 'vite-plus/test'
import { HISTORY_PAGE, confirms, movesOf, newestAgent } from '#features/manage-agent/model/agent.js'
import { changedName } from '#features/manage-agent/model/name.js'
import { agentRows, history } from '#testing/settings.js'
import {
  auditAction,
  auditDetail,
  auditQueryOf,
  auditTarget,
  changedSettings,
  versionNote,
  credentialName,
  credentialNumbers,
  defaultUsageRange,
  findingWords,
  formatTime,
  formatUsd,
  usageAmount,
  usageFreshness,
  isCallbackAddress,
  loginFailure,
  latestOnly,
  namesOf,
  orderedAgents,
  olderHistoryBefore,
  olderHistoryCursors,
  reauthCommand,
  requestIds,
  usageLabel,
  usageRangeDays,
  usageQueryRange,
} from './admin.js'
import type { AgentSummary, ConsistencyFinding, UsageTotals } from '@kodama/agents/protocol'

describe('configuration history', () => {
  it('describes automatic history entries and keeps free-form notes', () => {
    const first = history.find((row) => row.version === 1)
    if (!first) throw new Error('Missing first version')
    expect(versionNote(first)).toBe('エージェントを作成')
    expect(versionNote({ ...first, source: 'system', comment: 'seed' })).toBe('初期設定')
    const updated = 'Remove inherited MCP read confirmations'
    expect(versionNote({ ...first, version: 2, comment: updated })).toBe(
      'アプリの更新に合わせて調整',
    )
    expect(auditDetail({ comment: updated }, String)).toBe('メモ: アプリの更新に合わせて調整')
    expect(versionNote({ ...first, version: 3, comment: 'rollback to version 1' })).toBe(
      'バージョン 1 の内容を復元',
    )
    expect(versionNote({ ...first, version: 3, comment: 'create' })).toBe('create')
    expect(versionNote({ ...first, comment: 'check again' })).toBe('check again')
  })

  it('describes the settings a restore will change and ignores object key order', () => {
    const current = history[0]?.settings
    if (!current) throw new Error('Missing settings')
    expect(
      changedSettings(current, {
        ...current,
        model: { modelId: current.model.modelId, provider: current.model.provider },
        systemPrompt: 'Update the calendar',
        mcp: [],
        disabledMcpServerIds: ['mail'],
        toolPolicy: {},
      }),
    ).toEqual(['エージェントへの指示', '実行時の確認', '外部連携'])
  })
})

describe('changedName', () => {
  it('ignores surrounding whitespace without losing edits across a refresh', () => {
    expect(changedName(undefined, '')).toBeUndefined()
    expect(changedName('Research', ' Research ')).toBeUndefined()
    expect(changedName('Research', ' 調査係 ')).toBe('調査係')
    expect(changedName('Research', '')).toBe('')
  })
})

it('keeps working agents in recency order ahead of system, archived and removed agents', () => {
  const working = agentRows.find((agent) => agent.kind === 'working')
  const dedicated = agentRows.find((agent) => agent.kind === 'dedicated')
  if (!working || !dedicated) throw new Error('Missing agent fixtures')
  const other = { ...working, agentId: 'other', status: 'paused' } as const
  const removed = { ...working, agentId: 'removed', status: 'deleted' } as const
  const deleting = { ...working, agentId: 'deleting', status: 'deleting' } as const
  const archived = { ...working, agentId: 'archived', status: 'archived' } as const
  expect(orderedAgents([removed, deleting, dedicated, archived, other, working])).toEqual([
    other,
    working,
    dedicated,
    archived,
    deleting,
    removed,
  ])
})

describe('newestAgent', () => {
  it('recognizes apply progress at the same timestamp and desired version', () => {
    const pending = agentRows.find((row) => row.pending)
    if (!pending) throw new Error('Missing pending agent')
    const applied = { ...pending, appliedVersion: pending.desiredVersion, pending: false }
    expect(newestAgent(pending, applied)).toBe(applied)
    expect(newestAgent(applied, pending)).toBe(applied)
    const later = { ...pending, displayName: 'Renamed', updatedAt: applied.updatedAt + 1 }
    expect(newestAgent(later, applied)).toBe(later)
    expect(newestAgent(applied, later)).toBe(later)
    const otherVersion = { ...applied, desiredVersion: applied.desiredVersion + 1 }
    expect(newestAgent(pending, otherVersion)).toBe(pending)
  })
})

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
    expect(confirms('pause')).toBe(true)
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
  it('names the command that logs in again', () => {
    expect(reauthCommand({ provider: 'anthropic' })).toBe(
      'pnpm agent credentials login --provider anthropic',
    )
  })

  it('takes only the address ChatGPT sent the browser to', () => {
    expect(isCallbackAddress(' http://127.0.0.1:1455/auth/callback?code=a&state=b ')).toBe(true)
    expect(isCallbackAddress('http://localhost:1455/auth/callback?code=a')).toBe(false)
    expect(isCallbackAddress('code=a')).toBe(false)
  })

  it('words a failed sign-in without exposing raw internal error codes', () => {
    expect(loginFailure('credential_login: expired', 'ChatGPT')).toContain('期限が切れました')
    expect(loginFailure('credential_login: in_progress', 'ChatGPT')).toContain('処理中')
    expect(loginFailure('credential_login: sign_in_again', 'ChatGPT')).toContain(
      '最初からログインし直して',
    )
    expect(loginFailure('credential_login: network', 'ChatGPT')).toContain(
      '最初からログインし直して',
    )
    expect(loginFailure('credential_login: token_rejected_400_invalid_grant', 'ChatGPT')).toBe(
      'ChatGPT にコードが拒否されました。最初からやり直してください',
    )
    expect(loginFailure('credential_login: network', 'GitHub Copilot')).toBe(
      'GitHub Copilot から応答がありませんでした。最初からログインし直してください',
    )
    expect(loginFailure('credential_login: something_new', 'ChatGPT')).toBe(
      'ログインを完了できませんでした。最初からやり直してください',
    )
    expect(loginFailure('credential_unavailable: operation failed', 'ChatGPT')).toBe(
      '認証情報を利用できませんでした。',
    )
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

describe('usage dates', () => {
  it('includes both selected UTC dates and sends an exclusive end to the service', () => {
    expect(usageQueryRange('2026-12-31', '2026-12-31')).toEqual({
      from: '2026-12-31',
      to: '2027-01-01',
    })
    expect(usageQueryRange('2024-01-01', '2024-12-31')?.to).toBe('2025-01-01')
    expect(usageQueryRange('2024-01-01', '2025-01-01')).toBeUndefined()
    const weekly = usageRangeDays(new Date('2024-02-29T23:59:59Z'), 7)
    expect(usageQueryRange(weekly.from, weekly.through)).toEqual({
      from: '2024-02-23',
      to: '2024-03-01',
    })
  })

  it('does not request usage for incomplete or reversed dates', () => {
    expect(usageQueryRange('', '2026-01-01')).toBeUndefined()
    expect(usageQueryRange('2026-01-01', '')).toBeUndefined()
    expect(usageQueryRange('2026-02-29', '2026-03-03')).toBeUndefined()
    expect(usageQueryRange('2026-04-02', '2026-04-01')).toBeUndefined()
    expect(usageQueryRange('9999-12-30', '9999-12-31')).toBeUndefined()
  })
})

describe('formatting', () => {
  it('writes times, amounts, ranges, and usage keys', () => {
    expect(formatTime(null)).toBe('—')
    expect(formatTime(new Date(2026, 11, 2, 9, 5).getTime())).toBe('2026-12-02 09:05')
    expect(formatUsd(1.234)).toBe('$1.23')
    expect(formatUsd(0.0012)).toBe('$0.0012')
    expect(formatUsd(123456.789)).toBe('$123,456.79')
    expect(formatUsd(123456.789, true)).toBe('$123,456.78')
    expect(defaultUsageRange(new Date(Date.UTC(2026, 11, 2, 12)))).toEqual({
      from: '2026-11-03',
      through: '2026-12-02',
    })
    expect(usageRangeDays(new Date(Date.UTC(2026, 11, 2, 12)), 7)).toEqual({
      from: '2026-11-26',
      through: '2026-12-02',
    })
    const names = new Map([['agent-1', 'Kodama']])
    expect(usageLabel({ key: '["agent-1"]' }, names)).toBe('Kodama')
    expect(usageLabel({ key: '["019abf00-0000-7000-8000-0000000000ff"]' }, names)).toBe('削除済み')
    expect(usageLabel({ key: '["019abf00-0000-7000-8000-0000000000ff"]' }, names, '不明')).toBe(
      '不明',
    )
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

  it.each([
    [0.019, '$0.01', '$0.02'],
    [0.00019, '$0.0001', '$0.0002'],
  ] as const)('does not round a $%s lower bound above its measurement', (cost, bound, exact) => {
    const charged = { ...totals(1, 0), payAsYouGoCatalogCostUsd: cost }
    const zero = totals(0, 0)
    const usd = (reported: UsageTotals, partial: UsageTotals, unknown: number) =>
      usageAmount({ reported, partial, unknown }, (row) => row.payAsYouGoCatalogCostUsd, formatUsd)
    expect(usd(zero, charged, 0)).toBe(`${bound} 以上`)
    expect(usd(charged, zero, 1)).toBe(`${bound} 以上`)
    expect(usd(charged, zero, 0)).toBe(exact)
  })

  it('marks a total with partial or unknown attempts as a lower bound', () => {
    expect(tokens({ unknown: 0, reported: totals(3, 900), partial: totals(0, 0) })).toBe('900')
    expect(tokens({ unknown: 0, reported: totals(3, 900), partial: totals(1, 40) })).toBe(
      '940 以上',
    )
    expect(tokens({ unknown: 1, reported: totals(3, 900), partial: totals(0, 0) })).toBe('900 以上')
  })
})

describe('requestIds', () => {
  it('retains each unresolved ID until its own confirmation or explicit discard', () => {
    let next = 0
    const ids = requestIds(() => `id-${++next}`)
    expect(ids.for({ name: 'a' })).toBe('id-1')
    expect(ids.for({ name: 'a' })).toBe('id-1')
    expect(ids.for({ name: 'b' })).toBe('id-2')
    expect(ids.for({ name: 'a' })).toBe('id-1')
    ids.done({ name: 'b' })
    expect(ids.for({ name: 'a' })).toBe('id-1')
    expect(ids.for({ name: 'b' })).toBe('id-3')
    ids.discard()
    expect(ids.for({ name: 'a' })).toBe('id-4')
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
      row('019abf00-0000-7000-8000-0000000000c2', 'openai', 10),
    ])
    expect(Object.fromEntries(numbers)).toEqual({
      '019abf00-0000-7000-8000-0000000000c1': 1,
      '019abf00-0000-7000-8000-0000000000c2': 2,
      '019abf00-0000-7000-8000-0000000000c3': 3,
      '019abf00-0000-7000-8000-0000000000c4': 1,
    })
  })

  it('names a credential by its provider and number', () => {
    expect(credentialName({ provider: 'openai' }, 2)).toBe('openai 2')
    expect(credentialName({ provider: 'openai' })).toBe('openai')
  })
})

describe('auditDetail', () => {
  const agentId = '019abf00-0000-7000-8000-000000000001'
  const credentialId = '019abf00-0000-7000-8000-0000000000c1'
  const unknownId = '019abf00-0000-7000-8000-0000000000ff'
  const name = namesOf(
    [{ agentId, displayName: 'Kodama' }],
    [{ credentialId, provider: 'openai', createdAt: 1 }],
  )

  it('writes times, states, and lists in Japanese', () => {
    const at = new Date(2026, 11, 6, 23, 17).getTime()
    expect(auditDetail({ from: 'active', to: 'deleting', purgeAfter: at }, name)).toBe(
      '変更前: 稼働中 / 変更後: 削除待ち / 完全削除予定: 2026-12-06 23:17',
    )
    expect(auditDetail({ agents: ['a', 'b'], version: 3 }, name)).toBe(
      'エージェント: a、b / バージョン: 3',
    )
  })

  it('names the parts of an avatar', () => {
    expect(auditDetail({ color: 'violet', plumage: 'chick', accessory: 'mortarboard' }, name)).toBe(
      '色: 紫 / 鳥の種類: ひよこ / アクセサリー: 博士帽',
    )
  })

  it('omits internal-only fields like fingerprint', () => {
    expect(auditDetail({ fingerprint: 'ba56fa38402ae790b0d334a1480e4fda' }, name)).toBe('')
    const previousAgentId = '019abf00-0000-7000-8000-000000000010'
    expect(auditDetail({ previousAgentId, generation: 2 }, () => 'Kodama')).toBe(
      '以前のメインエージェント: Kodama',
    )
  })

  it('names known IDs and leaves out the others', () => {
    const serverId = '019abf00-0000-7000-8000-0000000000d1'
    const withServer = namesOf(
      [{ agentId, displayName: 'Kodama' }],
      [{ credentialId, provider: 'openai', createdAt: 1 }],
      [{ serverId, name: 'Linear' }],
      new Map([['openai', 'OpenAI']]),
    )
    expect(
      auditDetail({ credentialId, agents: [agentId, unknownId], serverId: unknownId }, withServer),
    ).toBe('認証情報: OpenAI 1 / エージェント: Kodama')
    expect(auditTarget({ action: 'agent.pause', targetId: agentId }, withServer)).toBe('Kodama')
    expect(auditTarget({ action: 'mcp.discover', targetId: serverId }, withServer)).toBe('Linear')
    expect(auditTarget({ action: 'mcp.discover', targetId: unknownId }, withServer)).toBe(
      'MCP サーバー',
    )
    expect(auditTarget({ action: 'consistency.check', targetId: 'consistency' }, withServer)).toBe(
      '整合性チェック',
    )
  })

  it('writes known actions in Japanese and keeps unknown keys as they are', () => {
    expect(auditAction('agent.pause')).toBe('一時停止')
    expect(auditAction('credential.put')).toBe('認証情報を登録')
    expect(auditAction('custom.action')).toBe('custom.action')
  })

  it('builds audit filters without empty entries', () => {
    expect(
      auditQueryOf({
        action: 'agent.pause',
        source: 'operator',
        targetId: 'agent-1',
        from: 1000,
        search: '  pause  ',
      }),
    ).toEqual({
      action: 'agent.pause',
      source: 'operator',
      targetId: 'agent-1',
      from: 1000,
      search: 'pause',
    })
    expect(auditQueryOf({ source: '', search: '   ' })).toEqual({})
  })
})

describe('latestOnly', () => {
  it('lets only the latest of overlapping reads apply, in any finishing order', () => {
    const reads = latestOnly()
    const first = reads.start()
    const second = reads.start()
    expect(reads.isLatest(first)).toBe(false)
    expect(reads.isLatest(second)).toBe(true)
  })
})

describe('usageFreshness', () => {
  const page = (pendingSources: number, oldestCheckedAt: number | null) => ({
    groups: [],
    total: {
      attempts: 0,
      failed: 0,
      unknown: 0,
      reported: 0,
      partial: 0,
      totalTokens: 0,
      payAsYouGoCatalogCostUsd: 0,
      subscriptionApiEquivalentUsd: 0,
    },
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

describe('findingWords', () => {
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

  it('words a credential that needs logging in again by its provider', () => {
    expect(
      findingWords(
        finding('credential_status', { provider: 'openai', credentialStatus: 'needs_reauth' }),
      ),
    ).toBe('openai の認証情報は再ログインが必要です')
    expect(findingWords(finding('credential_status', { credentialStatus: 'needs_reauth' }))).toBe(
      '認証情報は再ログインが必要です',
    )
  })

  it('names the provider an agent has no credential for', () => {
    expect(findingWords(finding('coverage', { provider: 'anthropic' }))).toBe(
      'anthropic の認証情報がありません',
    )
    expect(findingWords(finding('coverage', {}))).toBe('モデルのプロバイダーの認証情報がありません')
  })

  it('says how far a stuck purge got and what holds it back', () => {
    expect(
      findingWords(finding('stuck_purge', { purgeFrom: 'management', purgeTo: 'deleted' })),
    ).toBe('設定と権限の削除から再開し、削除を終えました')
    expect(
      findingWords(
        finding('stuck_purge', { purgeFrom: 'object', purgeTo: 'object', heldBy: 'usage' }),
      ),
    ).toBe('終わっていない実行があるため、使用量の取り込みで止まっています')
    expect(
      findingWords(
        finding('stuck_purge', {
          purgeFrom: 'management',
          purgeTo: 'memory',
          heldBy: 'memory_job',
        }),
      ),
    ).toBe('記憶の削除に進みました。記憶の処理が実行中のため、続きを待っています')
    expect(
      findingWords(finding('stuck_purge', { purgeFrom: 'management', purgeTo: 'archive' })),
    ).toBe('設定と権限の削除から再開し、履歴とファイルの削除に進みました')
    expect(findingWords(finding('stuck_purge', { purgeFrom: 'archive', purgeTo: 'archive' }))).toBe(
      '履歴とファイルの削除を再開しました。続きは次の削除処理で進めます',
    )
    expect(findingWords(finding('stuck_purge', { purgeFrom: 'memory', failure: 'Error' }))).toBe(
      '記憶の削除で止まっていて、再開できませんでした',
    )
  })

  it('tells a re-push that applied from one that did not', () => {
    const versions = { appliedVersion: 1, currentVersion: 2 }
    expect(
      findingWords(
        finding('version_drift', { ...versions, repush: { state: 'applied', appliedVersion: 2 } }),
      ),
    ).toBe('バージョン 2 を適用し直しました')
    expect(
      findingWords(
        finding('version_drift', { ...versions, repush: { state: 'pending', appliedVersion: 1 } }),
      ),
    ).toBe('バージョン 2 は、エージェントの処理が終わってから適用されます')
    expect(
      findingWords(
        finding('version_drift', { ...versions, repush: { state: 'failed', appliedVersion: 1 } }),
      ),
    ).toBe('バージョン 2 を適用できませんでした。適用済みはバージョン 1 です')
  })

  it('keeps the server text of a finding stored before findings had facts', () => {
    expect(findingWords(finding('orphan_memory', undefined, 'memory of a deleted agent'))).toBe(
      'memory of a deleted agent',
    )
  })
})

describe('auditDetail enum translation', () => {
  it('translates enum fields while preserving free-text fields like displayName', () => {
    expect(
      auditDetail(
        { displayName: 'active', slug: 'paused', comment: 'revoked', status: 'active' },
        (id) => id,
      ),
    ).toBe('名前: active / メモ: revoked / 状態: 稼働中')
    expect(auditDetail({ from: 'provisioning', to: 'active' }, (id) => id)).toBe(
      '変更前: 準備中 / 変更後: 稼働中',
    )
  })
})
