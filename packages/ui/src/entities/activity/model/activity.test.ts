import { describe, expect, test } from 'vite-plus/test'
import { activityOf, formatActivityDay } from './activity.js'
import type { NotificationItem } from '@kodama/agents/protocol'

const now = new Date(2026, 10, 25, 9, 30)
const at = (...parts: [number, number, number, number, number]) => new Date(...parts).toISOString()

describe('formatActivityDay', () => {
  test('groups local dates and disambiguates older years', () => {
    expect(formatActivityDay(at(2026, 10, 25, 9, 0), now)).toBe('今日')
    expect(formatActivityDay(at(2026, 10, 25, 0, 5), now)).toBe('今日')
    expect(formatActivityDay(at(2026, 10, 24, 23, 59), now)).toBe('昨日')
    expect(formatActivityDay(at(2026, 10, 23, 12, 0), now)).toBe('11/23')
    expect(formatActivityDay(at(2025, 9, 28, 12, 0), now)).toBe('2025/10/28')
  })
})

describe('activityOf', () => {
  const id = '12345678-1234-4321-8123-123456789012'
  const mcp = 'mcp_0123456789abcdef0123_fedcba9876543210fedc'
  const notice: NotificationItem = {
    seq: 1,
    source: 'contact',
    sourceId: id,
    outcome: 'succeeded',
    summary: `Contact ${id} to agent ${id}: succeeded.`,
    artifactIds: [],
    createdAt: 1000,
    expiresAt: 2000,
    readAt: null,
    referenceState: 'available',
  }

  test('names the recipient without leaking contact IDs even after the reference expires', () => {
    const recipient = { targetAgentId: id }
    const agents = [{ agentId: id, displayName: '調査係' }]
    expect(activityOf({ ...notice, ...recipient }, { agents }).summary).toBe(
      '調査係 から返信が届きました',
    )
    expect(activityOf({ ...notice, ...recipient, outcome: 'failed' }, { agents }).summary).toBe(
      '調査係 への依頼',
    )
    expect(activityOf({ ...notice, referenceState: 'expired' }).summary).toBe(
      '依頼先から返信が届きました',
    )
    expect(activityOf({ ...notice, source: 'outbox' }).summary).toBe(notice.summary)
  })

  test('does not repeat a long report title as its own detail or change the recorded outcome', () => {
    const title = '調査報告'.repeat(35)
    const report = activityOf({
      ...notice,
      source: 'outbox',
      outcome: 'failed',
      summary: title,
      details: `# ${title}`,
    })
    expect(report.outcome).toBe('failed')
    expect(report.summary.endsWith('…')).toBe(true)
    expect(report).not.toHaveProperty('detail')
  })

  test('shows the original request and the task that failed on a scheduled run', () => {
    expect(activityOf({ ...notice, details: '**先週**の最新情報を調べて' })).toMatchObject({
      summary: '依頼先から返信が届きました',
      detail: '先週の最新情報を調べて',
    })
    const task = activityOf({
      ...notice,
      source: 'schedule',
      outcome: 'failed',
      summary: 'Scheduled execution failed.',
      details: '毎週の売上報告をまとめる',
    })
    expect(task.summary).toBe('毎週の売上報告をまとめる')
    expect(
      activityOf({
        ...notice,
        source: 'schedule',
        summary: 'Schedule reached its execution limit.',
        details: '毎朝のニュース',
      }).summary,
    ).toBe(
      '「毎朝のニュース」は上限の回数まで実行したので終了します。続けるには、もう一度予約を頼んでください。',
    )
  })

  test('uses MCP display names on approval requests and hides internal tool names', () => {
    const request = {
      ...notice,
      source: 'approval' as const,
      toolName: mcp,
      summary: `Approval requested for ${mcp}`,
    }
    const mcpTools = { [mcp]: { serverName: 'Linear', remoteName: 'list_issues' } }
    expect(activityOf(request, { mcpTools }).summary).toBe(
      'Linear / list_issues の承認を依頼しました',
    )
    expect(activityOf(request).summary).toBe('MCP ツール の承認を依頼しました')
    expect(
      activityOf({ ...notice, source: 'approval', summary: request.summary }).summary,
    ).not.toContain(mcp)
  })

  test('renders system notices without protocol messages, preserving custom summaries', () => {
    const custom = 'Contact the vendor before Friday'
    expect(activityOf({ ...notice, summary: custom }).summary).toBe(custom)
    expect(
      activityOf({
        ...notice,
        source: 'schedule',
        outcome: 'failed',
        summary: 'Scheduled execution failed.',
      }).summary,
    ).toBe('予約したタスクの実行')
    expect(activityOf({ ...notice, source: 'schedule', summary: '週次の集計' }).summary).toBe(
      '週次の集計',
    )
    expect(
      activityOf({
        ...notice,
        source: 'mcp',
        outcome: 'failed',
        summary: `MCP server ${id} requires operator attention: schema_changed. No tools were automatically added or retried.`,
      }).summary,
    ).toContain('ツール一覧')
    expect(
      activityOf({
        ...notice,
        source: 'mcp',
        outcome: 'failed',
        summary: `MCP credential ${id} is unavailable (revoked).`,
      }).summary,
    ).toContain('ログインの情報')
  })

  test('keeps a notification’s source, outcome, summary, and read state', () => {
    const createdAt = new Date(2026, 10, 25, 8, 12).getTime()
    expect(
      activityOf({
        seq: 7,
        source: 'contact',
        sourceId: 'c1',
        outcome: 'succeeded',
        summary: 'research から返信',
        artifactIds: [],
        createdAt,
        expiresAt: createdAt + 1,
        readAt: null,
        referenceState: 'available',
      }),
    ).toEqual({
      id: 'n7',
      at: new Date(createdAt).toISOString(),
      source: 'contact',
      outcome: 'succeeded',
      summary: 'research から返信',
      unread: true,
    })
  })
})
