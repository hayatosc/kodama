import { describe, expect, test, vi } from 'vite-plus/test'
import {
  assistantEntry,
  block,
  event,
  eventEntry,
  failedEntry,
  toolResultEntry,
  userEntry,
} from '#testing/events.js'
import { agents, ids } from '#testing/workspace.js'
import { resolveTarget } from './agent-reference.js'
import { createLiveWorkspace } from './live.svelte.js'
import { FLASH_MS } from './transcript.js'

describe('resolveTarget', () => {
  test('finds an agent by ID, a unique ID prefix or a name only one agent has', () => {
    expect(resolveTarget(agents, ids.research)?.agentId).toBe(ids.research)
    expect(resolveTarget(agents, 'research')?.agentId).toBe(ids.research)
    expect(resolveTarget([...agents, ...agents], 'research')).toBeUndefined()
    expect(resolveTarget(agents, 'nobody')).toBeUndefined()
    expect(resolveTarget(agents, '7F3A9C21')?.agentId).toBe(ids.research)
    expect(resolveTarget(agents, '019abf00')).toBeUndefined()
  })
})

describe('createLiveWorkspace', () => {
  test('rows follow their events and fall back to the registry without any', () => {
    let time = 1000
    const live = createLiveWorkspace(
      () => agents,
      () => time,
    )
    live.dispatch(ids.kodama, event.runStart(1))
    live.dispatch(ids.kodama, event.messageStart())
    live.dispatch(ids.kodama, event.text('骨組み'))
    const [kodama, research] = live.agents
    expect(kodama).toMatchObject({
      status: 'running',
      avatar: { color: 'ink', pose: 'write' },
      latest: '返答を作成しています',
    })
    expect(research).toEqual(agents[1])

    live.dispatch(
      ids.kodama,
      event.messageEnd(assistantEntry(2, [block.text('骨組みです\n詳しく')])),
    )
    live.dispatch(ids.kodama, event.done(1, 1, 2))
    live.dispatch(ids.kodama, event.runEnd(1))
    expect(live.agents[0]).toMatchObject({ status: 'live', avatar: { pose: 'happy' } })
    expect(live.agents[0]?.latest).toBe('骨組みです')
    time += FLASH_MS
    live.dispatch(ids.research, event.inbox())
    expect(live.agents[0]?.avatar.pose).toBe('idle')
    live.dispose()
  })

  test('a row shows the report of a run that ended without further words', () => {
    const live = createLiveWorkspace(() => agents)
    live.dispatch(
      ids.kodama,
      event.snapshot([
        assistantEntry(1, [block.toolCall('call', 'send_outbox', { summary: '水を飲む時間です' })]),
        toolResultEntry(
          2,
          'call',
          'send_outbox',
          JSON.stringify({ seq: 1, deliveryState: 'dispatched' }),
        ),
        assistantEntry(3, [block.text('')]),
      ]),
    )
    expect(live.agents[0]?.latest).toBe('水を飲む時間です')
    live.dispose()
  })

  test('an event leaves the rows of the other agents as they were', () => {
    const live = createLiveWorkspace(() => agents)
    live.dispatch(ids.kodama, event.snapshot([assistantEntry(1, [block.text('終わりました')])]))
    live.dispatch(ids.research, event.snapshot([]))
    const [kodama, research] = live.agents
    live.dispatch(ids.research, event.runStart(1))
    expect(live.agents[0]).toBe(kodama)
    expect(live.agents[1]).not.toBe(research)
    live.dispose()
  })

  test('is idle only after a snapshot with no run and nothing queued', () => {
    const live = createLiveWorkspace(() => agents)
    const idle = () => live.agents[0]?.idle === true
    expect(idle()).toBe(false)
    live.dispatch(ids.kodama, event.inbox())
    expect(idle()).toBe(false)
    live.dispatch(ids.kodama, event.snapshot([]))
    expect(idle()).toBe(true)
    live.dispatch(ids.kodama, event.snapshot([], { running: true }))
    expect(idle()).toBe(false)
    live.dispatch(ids.kodama, event.snapshot([], { inbox: [3] }))
    expect(idle()).toBe(false)
    live.dispose()
  })

  test('applies every delta without replacing the history read by the activity feed', () => {
    const workspace = createLiveWorkspace(() => agents)
    workspace.dispatch(ids.kodama, event.runStart(1))
    const live = workspace.live(ids.kodama)
    workspace.dispatch(ids.kodama, event.messageStart())
    workspace.dispatch(ids.kodama, event.thinking('調査中'))
    workspace.dispatch(ids.kodama, event.text('お待たせ'))
    workspace.dispatch(ids.kodama, event.text('しました。'))
    expect(workspace.live(ids.kodama)).toBe(live)
    expect(live.draft).toMatchObject([
      { type: 'thinking', text: '調査中' },
      { type: 'text', text: 'お待たせしました。' },
    ])
    workspace.dispose()
  })

  test('restores a failed reply without making an old conversation look new', () => {
    let time = 5000
    const live = createLiveWorkspace(
      () => agents,
      () => time,
    )
    const id = ids.kodama
    const snapshot = event.snapshot([
      userEntry(1, '調査', 123),
      failedEntry(2, 'provider unavailable'),
    ])
    live.dispatch(id, snapshot)
    const before = live.agents[0]?.latestAt
    time += 30_000
    live.dispatch(id, event.unanswered(1, 'model_error', 1))
    expect(live.agents[0]).toMatchObject({
      latestAt: before,
      status: 'error',
      latest: '応答できませんでした',
    })
    live.dispose()
  })

  test('a replacement snapshot does not mark an idle agent newly active', () => {
    let time = 1000
    const live = createLiveWorkspace(
      () => agents,
      () => time,
    )
    live.dispatch(ids.kodama, event.snapshot([]))
    expect(live.agents[0]?.latestAt).toBe(agents[0]?.latestAt)
    live.dispatch(ids.kodama, event.runStart(1))
    time = 5000
    live.dispatch(ids.kodama, event.snapshot([]))
    expect(live.agents[0]?.latestAt).toBe(new Date(1000).toISOString())
    live.dispose()
  })

  test('a reconnect after a missed reply uses its committed time, not the reconnect time', () => {
    let time = 1000
    const live = createLiveWorkspace(
      () => agents,
      () => time,
    )
    live.dispatch(ids.kodama, event.runStart(1))
    time = 9000
    const entry = assistantEntry(2, [block.text('Missed reply')])
    live.dispatch(
      ids.kodama,
      event.snapshot([
        { ...entry, model: entry.model?.map((message) => ({ ...message, timestamp: 5000 })) ?? [] },
      ]),
    )
    expect(live.agents[0]).toMatchObject({
      latest: 'Missed reply',
      latestAt: new Date(5000).toISOString(),
    })
    live.dispose()
  })

  test('sends a letter to the contacted agent and back when the call returns', () => {
    const live = createLiveWorkspace(
      () => agents,
      () => 1000,
    )
    const call = block.toolCall('t1', 'contact_agent', {
      target: ids.research,
      message: '論文側を',
    })
    live.dispatch(ids.kodama, event.runStart(1))
    live.dispatch(ids.kodama, event.messageEnd(assistantEntry(2, [call])))
    live.dispatch(ids.kodama, event.toolStart('t1', 'contact_agent', { target: ids.research }))
    expect(live.flights).toEqual([{ id: 0, from: ids.kodama, to: ids.research }])
    expect(live.agents[0]?.avatar).toMatchObject({ pose: 'idle', prop: 'letter' })
    expect(live.agents[0]?.latest).toBe('research の返信待ち')
    live.land(0)
    live.dispatch(
      ids.kodama,
      event.toolEnd(
        't1',
        'contact_agent',
        toolResultEntry(
          3,
          't1',
          'contact_agent',
          JSON.stringify({ status: 'answered', agentId: ids.mailer }),
        ),
      ),
    )
    expect(live.flights).toEqual([{ id: 1, from: ids.mailer, to: ids.kodama }])
    live.dispose()
  })

  test.each(['7f3', '7f3a'])('does not fly to a short or ambiguous prefix %s', (target) => {
    const live = createLiveWorkspace(
      () => agents,
      () => 1000,
      () => {},
      () => [...agents, { agentId: '7f3a0000-0000-7000-8000-000000000000', displayName: 'other' }],
    )
    const args = { target }
    live.dispatch(ids.kodama, event.runStart(1))
    live.dispatch(
      ids.kodama,
      event.messageEnd(assistantEntry(2, [block.toolCall('t1', 'contact_agent', args)])),
    )
    live.dispatch(ids.kodama, event.toolStart('t1', 'contact_agent', args))
    expect(live.flights).toEqual([])
    expect(live.agents[0]?.latest).toBe('依頼先からの返信待ち')
    live.dispose()
  })

  test.each(['pending', 'deferred', 'failed', 'cancelled', 'unanswered', 'expired'])(
    'no return letter for a %s contact',
    (status) => {
      const live = createLiveWorkspace(
        () => agents,
        () => 1000,
      )
      live.dispatch(
        ids.kodama,
        event.messageEnd(
          assistantEntry(2, [block.toolCall('t1', 'contact_agent', { target: ids.research })]),
        ),
      )
      live.dispatch(
        ids.kodama,
        event.toolEnd(
          't1',
          'contact_agent',
          toolResultEntry(
            3,
            't1',
            'contact_agent',
            JSON.stringify({ status, agentId: ids.research }),
          ),
        ),
      )
      expect(live.flights).toEqual([])
      live.dispose()
    },
  )

  test('names a contact target given by UUID with its display name', () => {
    const live = createLiveWorkspace(
      () => agents,
      () => 1000,
    )
    const args = { target: ids.research }
    live.dispatch(ids.kodama, event.runStart(1))
    live.dispatch(
      ids.kodama,
      event.messageEnd(assistantEntry(2, [block.toolCall('t1', 'contact_agent', args)])),
    )
    live.dispatch(ids.kodama, event.toolStart('t1', 'contact_agent', args))
    expect(live.agents[0]?.latest).toBe('research の返信待ち')
    live.dispose()
  })

  test('settles a queued or failed registry row once a run succeeds', () => {
    const live = createLiveWorkspace(
      () => agents,
      () => 1000,
    )
    expect(live.agents.find((row) => row.agentId === ids.scheduler)?.status).toBe('queued')
    live.dispatch(ids.scheduler, event.runStart(1))
    live.dispatch(ids.scheduler, event.done(1, 1, 2))
    live.dispatch(ids.scheduler, event.inbox())
    live.dispatch(ids.scheduler, event.runEnd(1))
    expect(live.agents.find((row) => row.agentId === ids.scheduler)?.status).toBe('live')
    live.dispatch(ids.mailer, event.runStart(1))
    live.dispatch(ids.mailer, event.done(1, 1, 2))
    live.dispatch(ids.mailer, event.runEnd(1))
    expect(live.agents.find((row) => row.agentId === ids.mailer)?.status).toBe('live')
    live.dispose()
  })

  test('lists the queue with the text this screen sent', () => {
    const live = createLiveWorkspace(
      () => agents,
      () => 1000,
    )
    live.labelOnAck(ids.kodama, '出典のURLも添えて')(3)
    live.labelOnAck(ids.research, 'research への別の依頼')(3)
    live.dispatch(ids.kodama, {
      type: 'inbox_update',
      items: [event.queued(3, 'followUp'), event.queued(4, 'steer'), event.queued(5, 'write')],
    })
    expect(live.queue(ids.kodama)).toEqual([
      { submissionId: 3, mode: 'followUp', text: '出典のURLも添えて' },
      { submissionId: 4, mode: 'steer', text: 'メッセージ（本文なし）' },
    ])
    expect(live.agents[0]?.status).toBe('queued')
    live.dispatch(ids.kodama, { type: 'inbox_update', items: [event.queued(5, 'write')] })
    expect(live.queue(ids.kodama)).toEqual([])
    expect(live.agents[0]?.status).not.toBe('queued')
    live.dispose()
  })

  test('binds text to queued IDs in either order and forgets removals and settlements', () => {
    const live = createLiveWorkspace(() => agents)
    const agent = ids.kodama
    const first = live.labelOnAck(agent, 'ack first')
    first(5)
    live.dispatch(agent, event.inbox(4))
    live.dispatch(agent, event.inbox(5))
    expect(live.queue(agent)[0]?.text).toBe('ack first')
    const late = live.labelOnAck(agent, 'event first')
    live.dispatch(agent, event.inbox(5, 6))
    late(6)
    expect(live.queue(agent).map((m) => m.text)).toEqual(['ack first', 'event first'])
    live.dispatch(agent, event.inbox(6))
    live.dispatch(agent, event.done(6, 3, 4))
    const terminal = live.labelOnAck(agent, 'terminal before ack')
    live.dispatch(agent, event.inbox(7))
    live.dispatch(agent, event.unanswered(7, 'aborted'))
    terminal(7)
    expect(live.queue(agent)).toEqual([])
    const removed = live.labelOnAck(agent, 'removed before ack')
    live.dispatch(agent, event.inbox(8))
    live.dispatch(agent, event.inbox())
    removed(8)
    live.dispatch(agent, event.inbox(5, 6, 7, 8))
    expect(live.queue(agent).map((m) => m.text)).toEqual(Array(4).fill('メッセージ（本文なし）'))
    live.dispose()
  })

  test('a replacing snapshot retains only exact queued IDs, even when it crosses dispatch', () => {
    const live = createLiveWorkspace(() => agents)
    const agent = ids.kodama
    const included = live.labelOnAck(agent, 'still queued')
    const missed = live.labelOnAck(agent, 'uncertain')
    live.labelOnAck(agent, 'pruned')(3)
    live.dispatch(agent, event.snapshot([], { inbox: [5] }))
    included(5)
    missed(6)
    live.dispatch(agent, event.inbox(3, 5, 6))
    expect(live.queue(agent).map((m) => m.text)).toEqual([
      'メッセージ（本文なし）',
      'still queued',
      'メッセージ（本文なし）',
    ])
    live.dispose()
  })

  test('checks admission per agent, not reply time or traffic on another agent', () => {
    vi.useFakeTimers()
    const recover = vi.fn()
    const live = createLiveWorkspace(() => agents, Date.now, undefined, undefined, recover)
    try {
      const agent = ids.kodama
      live.dispatch(agent, event.snapshot([]))
      const early = live.labelOnAck(agent, 'early')
      live.dispatch(agent, event.done(1, 1, 2))
      early(1)
      live.labelOnAck(agent, 'queued')(2)
      live.dispatch(agent, event.inbox(2))
      vi.advanceTimersByTime(10_000)
      expect(recover).not.toHaveBeenCalled()
      live.labelOnAck(agent, 'missed')(3)
      live.dispatch(agent, event.snapshot([]))
      vi.advanceTimersByTime(10_000)
      expect(recover).not.toHaveBeenCalled()
      live.labelOnAck(agent, 'silent')(4)
      live.dispatch(ids.research, event.done(4, 1, 2))
      live.labelOnAck(agent, 'also silent')(5)
      vi.advanceTimersByTime(10_000)
      expect(recover).toHaveBeenCalledTimes(1)
      live.labelOnAck(agent, 'pending')(6)
      const late = live.labelOnAck(agent, 'late')
      live.dispose()
      late(7)
      vi.advanceTimersByTime(10_000)
      expect(recover).toHaveBeenCalledTimes(1)
    } finally {
      live.dispose()
      vi.useRealTimers()
    }
  })

  test('asks for the approvals again when a call is deferred or an approval resumes', () => {
    const asked: string[] = []
    const live = createLiveWorkspace(
      () => agents,
      () => 1000,
      (agentId) => asked.push(agentId),
    )
    const deferred = JSON.stringify({ status: 'deferred', approvalId: 'a1', toolName: 'web_fetch' })
    live.dispatch(ids.kodama, event.toolStart('t1', 'web_fetch', { url: 'https://example.com' }))
    live.dispatch(
      ids.kodama,
      event.toolEnd('t2', 'web_search', toolResultEntry(3, 't2', 'web_search', '5 件')),
    )
    expect(asked).toEqual([])
    live.dispatch(
      ids.kodama,
      event.toolEnd('t1', 'web_fetch', toolResultEntry(4, 't1', 'web_fetch', deferred)),
    )
    live.dispatch(ids.research, event.entry(eventEntry(5, 'approval')))
    live.dispatch(ids.research, event.entry(eventEntry(6, 'webhook')))
    expect(asked).toEqual([ids.kodama, ids.research])
    live.dispose()
  })
})
