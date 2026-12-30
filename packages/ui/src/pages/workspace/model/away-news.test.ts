import { describe, expect, test, vi } from 'vite-plus/test'
import {
  assistantEntry,
  block,
  event,
  peerEntry,
  scheduledEntry,
  toolResultEntry,
  userEntry,
} from '#testing/events.js'
import { ids } from '#testing/workspace.js'
import { createNewsWatch, createRoomWatch } from './away-news.js'
import { applyEvent, emptyLive } from './transcript.js'
import type { AgentEvent } from '@kodama/agents/protocol'

function watched() {
  const tell = vi.fn<(agentId: string, news: { key: string; text: string }) => void>()
  const observe = createNewsWatch(tell)
  let live = emptyLive()
  return {
    told: () => tell.mock.calls.map(([, news]) => news.text),
    play: (...events: AgentEvent[]) => {
      for (const item of events) {
        live = applyEvent(live, item, 1000)
        observe(ids.kodama, live)
      }
    },
  }
}

const reply = (entry: number, text: string) =>
  event.messageEnd(assistantEntry(entry, [block.text(text)]))

describe('news for a user who looks elsewhere', () => {
  test('tells an answer once, when its run has ended', () => {
    const { told, play } = watched()
    play(event.snapshot([userEntry(1, '前の質問'), assistantEntry(2, [block.text('前の答え')])]))
    play(event.entry(userEntry(3, '質問')), event.runStart(1), reply(4, '答え'))
    expect(told()).toEqual([])
    play(event.done(1, 3, 4), event.runEnd(1), event.inbox())
    expect(told()).toEqual(['答え'])
  })

  test('tells what a reservation reports, and nothing when it reports nothing', () => {
    const { told, play } = watched()
    play(event.snapshot([]))
    play(event.entry(scheduledEntry(1, 'task', 0)), event.runStart(1), reply(2, '異常なし'))
    play(event.runEnd(1))
    expect(told()).toEqual([])
    play(event.entry(scheduledEntry(3, 'task', 0)), event.runStart(2))
    play(
      event.messageEnd(
        assistantEntry(4, [block.toolCall('call', 'send_outbox', { summary: '水を飲む時間です' })]),
      ),
      event.toolEnd(
        'call',
        'send_outbox',
        toolResultEntry(
          5,
          'call',
          'send_outbox',
          JSON.stringify({ seq: 1, deliveryState: 'dispatched' }),
        ),
      ),
      reply(6, ''),
      event.runEnd(2),
    )
    expect(told()).toEqual(['水を飲む時間です'])
  })

  test('keeps what one agent answers another to itself', () => {
    const { told, play } = watched()
    play(event.snapshot([]))
    play(
      event.entry(peerEntry(1, ids.research, 0, '調べて')),
      event.runStart(1),
      reply(2, '調べました'),
    )
    play(event.runEnd(1))
    expect(told()).toEqual([])
  })
})

test('a room is told once each time its members come to rest', () => {
  const settled = vi.fn()
  const observe = createRoomWatch(settled)
  const room = (lastMessageSeq: number, working: boolean) => ({
    workspaceId: 'room',
    lastMessageSeq,
    working,
  })
  observe([room(4, false)])
  observe([room(5, true)])
  observe([room(6, true)])
  expect(settled).not.toHaveBeenCalled()
  observe([room(7, false)])
  observe([room(7, false)])
  expect(settled.mock.calls).toEqual([[room(7, false)]])
})
