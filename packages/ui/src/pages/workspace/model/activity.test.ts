import { describe, expect, test } from 'vite-plus/test'
import {
  assistantEntry,
  block,
  event,
  eventEntry,
  failedEntry,
  peerEntry,
  scheduledEntry,
  toolResultEntry,
  userEntry,
} from '#testing/events.js'
import { workActivity } from './activity.js'
import { applyEvent, emptyLive } from './transcript.js'
import type { DeferredCallView, NotificationItem, TaskProgressView } from '@kodama/agents/protocol'

const request = userEntry(1, '来週の発表資料をまとめて\nリンクも添えて', 100)
const progress: TaskProgressView = {
  slug: 'slides',
  title: '発表資料の準備',
  summary: '出典を確認中',
  updatedAt: 200,
  status: 'in_progress',
}
const call: DeferredCallView = {
  approvalId: 'request-1',
  toolName: 'create_agent',
  argumentsJson: '{}',
  reason: '',
  state: 'pending',
  createdAt: 100,
  expiresAt: 900,
}
const notice: NotificationItem = {
  seq: 1,
  source: 'approval',
  sourceId: call.approvalId,
  outcome: 'succeeded',
  summary: 'Approval requested for create_agent',
  artifactIds: [],
  createdAt: 100,
  expiresAt: 900,
  readAt: null,
  referenceState: 'available',
}
const defaults = { agents: [], notifications: [], approvals: [], progress: [], tasks: [] }
const snapshot = (...args: Parameters<typeof event.snapshot>) =>
  applyEvent(emptyLive(), event.snapshot(...args), 0)
const deferred = [
  request,
  assistantEntry(2, [block.toolCall('t1', call.toolName, {})]),
  toolResultEntry(
    3,
    't1',
    call.toolName,
    JSON.stringify({
      status: 'deferred',
      approvalId: call.approvalId,
      toolName: call.toolName,
    }),
  ),
]

describe('workActivity', () => {
  test('lists current work first, then recent requests with concise readable replies', () => {
    const live = snapshot([
      request,
      assistantEntry(2, [
        block.thinking('private'),
        block.text('**要点**を[資料](https://example.org)に反映しました。\n以下は補足'),
      ]),
      userEntry(3, '参考文献もお願い', 300),
      assistantEntry(4, [block.text('追記しました')]),
    ])
    const items = workActivity({ ...defaults, live, progress: [progress], notifications: [notice] })
    expect(items).toMatchObject([
      { source: 'task', status: 'in_progress', summary: '発表資料の準備', detail: '出典を確認中' },
      { entryKey: 'e3', summary: '参考文献もお願い', detail: '追記しました' },
      {
        entryKey: 'e1',
        summary: '来週の発表資料をまとめて',
        detail: '要点を資料に反映しました。',
        at: new Date(100).toISOString(),
      },
    ])
    expect(JSON.stringify(items)).not.toMatch(/private|https:|create_agent/)
  })

  test('keeps the current request visible while working and excludes reasoning', () => {
    const live = snapshot([request, assistantEntry(2, [block.thinking('private')])], {
      running: true,
    })
    const subject = '来週の発表資料をまとめて'
    const [current] = workActivity({ ...defaults, live, runningLabel: subject })
    expect(current?.summary).toBe(subject)
    expect(current?.detail).toBeUndefined()
    const items = workActivity({ ...defaults, live, runningLabel: 'ウェブ検索中' })
    expect(items).toMatchObject([
      { summary: '来週の発表資料をまとめて', status: 'in_progress', detail: 'ウェブ検索中' },
    ])
    expect(JSON.stringify(items)).not.toContain('private')
  })

  test('links a saved checkpoint to the original request without repeating the request', () => {
    const live = snapshot([
      request,
      assistantEntry(2, [
        block.toolCall('t1', 'task_write', { slug: progress.slug, body: 'private' }),
      ]),
      toolResultEntry(3, 't1', 'task_write', '{"status":"applied"}'),
      assistantEntry(4, [block.text('調査を始めました')]),
    ])
    const items = workActivity({ ...defaults, live, progress: [progress] })
    expect(items).toMatchObject([
      { entryKey: 'e1', status: 'in_progress', summary: progress.title },
    ])
    expect(JSON.stringify(items)).not.toContain('private')
    const stale = workActivity({ ...defaults, live, progress: [{ ...progress, updatedAt: 50 }] })
    expect(stale).toHaveLength(2)
    expect(stale[0]).not.toHaveProperty('entryKey')
  })

  test('links only pending approvals to the request, even across refreshes and decisions', () => {
    const live = snapshot(deferred)
    const data = { ...defaults, live, approvals: [call], notifications: [notice] }
    expect(workActivity(data)).toMatchObject([
      { entryKey: 'approval-request-1', status: 'waiting', detail: 'エージェントの作成' },
    ])
    const resolved = workActivity({
      ...data,
      decisions: [{ approvalId: call.approvalId, state: 'denied' }],
    })
    expect(resolved).toMatchObject([
      { entryKey: 'e1', detail: 'エージェントの作成\u3000拒否しました' },
    ])
    expect(resolved[0]).not.toHaveProperty('status')
    const approved = snapshot([
      ...deferred,
      {
        ...eventEntry(4, 'approval'),
        data: {
          source: 'approval',
          decisions: [{ approvalId: call.approvalId, decision: 'approve' }],
        },
      },
      assistantEntry(5, [block.text('資料担当を作成しました')]),
    ])
    expect(workActivity({ ...data, live: approved })).toMatchObject([
      { entryKey: 'e1', detail: '資料担当を作成しました' },
    ])
  })

  test('keeps outstanding work even without history, omitting old approval notifications', () => {
    const data = { ...defaults, live: emptyLive(), notifications: [notice] }
    expect(workActivity(data)).toEqual([])
    expect(workActivity({ ...data, approvals: [call] })).toMatchObject([
      { source: 'approval', status: 'waiting', summary: 'エージェントの作成' },
    ])
  })

  test('collects pending decisions for a request and links to its first remaining question', () => {
    const other = { ...call, approvalId: 'request-2', toolName: 'execute_code' }
    const live = snapshot([
      ...deferred,
      assistantEntry(4, [block.toolCall('t2', other.toolName, {})]),
      toolResultEntry(
        5,
        't2',
        other.toolName,
        JSON.stringify({
          status: 'deferred',
          approvalId: other.approvalId,
          toolName: other.toolName,
        }),
      ),
    ])
    const data = { ...defaults, live, approvals: [call, other] }
    expect(workActivity(data)).toMatchObject([
      {
        summary: '来週の発表資料をまとめて',
        entryKey: 'approval-request-1',
        detail: 'エージェントの作成 ほか1件',
      },
    ])
    expect(
      workActivity({ ...data, decisions: [{ approvalId: call.approvalId, state: 'approved' }] }),
    ).toMatchObject([{ entryKey: 'approval-request-2', status: 'waiting', detail: 'コードの実行' }])
    expect(workActivity({ ...data, live: emptyLive() })).toMatchObject([
      { entryKey: 'approval-request-1', summary: 'エージェントの作成 ほか1件' },
    ])
  })

  test('shows the task being handled for another agent without exposing internal identifiers', () => {
    const live = snapshot([peerEntry(1, 'peer', 1, '引用を確認して')], { running: true })
    expect(
      workActivity({ ...defaults, live, agents: [{ agentId: 'peer', displayName: '調査担当' }] }),
    ).toMatchObject([
      {
        entryKey: 'e1',
        source: 'peer',
        summary: '調査担当 からの依頼: 引用を確認して',
        status: 'in_progress',
      },
    ])
  })

  test('does not assign a peer reply or a scheduled run to an earlier request', () => {
    const live = snapshot(
      [
        request,
        assistantEntry(2, [block.text('まとめました')]),
        peerEntry(3, 'peer', 1, '別の依頼'),
        assistantEntry(4, [block.text('関係のない回答')]),
        scheduledEntry(5, 'morning', 500),
      ],
      { running: true },
    )
    expect(
      workActivity({
        ...defaults,
        live,
        tasks: [
          {
            taskId: 'morning',
            instruction: '朝のまとめを送る',
            state: 'active',
            rule: { kind: 'interval', start: 0, every: 86400000 },
            category: 'schedule',
            sessionMode: 'new',
          },
        ],
      }),
    ).toMatchObject([
      { source: 'schedule', entryKey: 'e5', summary: '朝のまとめを送る', status: 'in_progress' },
      { source: 'run', detail: 'まとめました' },
      { source: 'peer', detail: '関係のない回答' },
    ])
  })

  test('links each delivered report to its visible message, including a matching final reply', () => {
    const summary = '**予約**の確認'
    const details = '明日の予定は[2件](https://example.org)です。'
    const report = { ...notice, source: 'outbox' as const, seq: 12, summary, details }
    const entries = [
      scheduledEntry(1, 'morning', 500),
      assistantEntry(2, [block.toolCall('report', 'send_outbox', { summary, details })]),
      toolResultEntry(
        3,
        'report',
        'send_outbox',
        JSON.stringify({ seq: 12, deliveryState: 'dispatched' }),
      ),
    ]
    const data = { ...defaults, notifications: [report, { ...report, seq: 13 }] }
    const items = workActivity({ ...data, live: snapshot(entries) })
    expect(items).toHaveLength(2)
    const first = items.find((item) => item.id === 'n12')
    const other = items.find((item) => item.id === 'n13')
    expect(first).toMatchObject({
      entryKey: 'e2.0',
      summary: '予約の確認',
      detail: '明日の予定は2件です。',
    })
    expect(other).not.toHaveProperty('entryKey')
    const live = snapshot([...entries, assistantEntry(4, [block.text(`${summary}\n\n${details}`)])])
    const repeated = workActivity({ ...data, live })
    expect(repeated).toHaveLength(2)
    expect(repeated.find((item) => item.id === 'n12')).toMatchObject({ entryKey: 'e4.0' })
    expect(repeated.find((item) => item.id === 'n13')).not.toHaveProperty('entryKey')
    const running = snapshot(entries, { running: true })
    expect(
      workActivity({ ...data, live: running }).find((item) => item.id === 'n12'),
    ).not.toHaveProperty('entryKey')
  })

  test('keeps each message of a batched notification linked to its own report', () => {
    const entries = ['明日の天気', '次の会議'].flatMap((summary, index) => {
      const seq = index + 1
      return [
        assistantEntry(seq * 2, [block.toolCall(`r${seq}`, 'send_outbox', { summary })]),
        toolResultEntry(
          seq * 2 + 1,
          `r${seq}`,
          'send_outbox',
          JSON.stringify({ seq, deliveryState: 'pending' }),
        ),
      ]
    })
    const live = snapshot([
      ...entries,
      { ...userEntry(6, ''), kind: 'kodama.outbox-dispatched', data: { sequences: [1, 2] } },
    ])
    const items = workActivity({
      ...defaults,
      live,
      notifications: [{ ...notice, seq: 2, source: 'outbox', summary: '明日の天気\n• 次の会議' }],
    })
    expect(items).toMatchObject([
      { summary: '次の会議', entryKey: 'e4.0', unread: true },
      { summary: '明日の天気', entryKey: 'e2.0' },
    ])
  })

  test('shows successful retries and final failures without exposing model errors', () => {
    const live = snapshot([
      request,
      failedEntry(2, 'private failure'),
      assistantEntry(3, [block.text('まとめました')]),
      userEntry(4, '続き', 400),
      failedEntry(5, 'private failure'),
    ])
    const items = workActivity({ ...defaults, live })
    expect(items).toMatchObject([
      { entryKey: 'e4', outcome: 'failed' },
      { entryKey: 'e1', outcome: 'succeeded', detail: 'まとめました' },
    ])
    expect(JSON.stringify(items)).not.toContain('private failure')
  })
})
