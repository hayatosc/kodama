/** The retained tool clock as the workspace renders a conversation again. @module */
import { render } from 'svelte/server'
import { afterEach, expect, test, vi } from 'vite-plus/test'
import { assistantEntry, assistantMessage, block, event, userEntry } from '#testing/events.js'
import { applyEvent, emptyLive, type AgentLive } from '../model/transcript.js'
import Transcript from './Transcript.svelte'

afterEach(() => vi.useRealTimers())

test('returning to a running conversation renders time since tool_execution_start', () => {
  vi.useFakeTimers()
  vi.setSystemTime(1000)
  const running = [
    event.runStart(1),
    event.messageEnd(assistantEntry(2, [block.toolCall('t1', 'web_fetch', {})])),
    event.toolStart('t1', 'web_fetch', {}),
  ].reduce((live, item) => applyEvent(live, item, Date.now()), emptyLive())
  const show = (live: AgentLive) => render(Transcript, { props: { live, agents: [] } }).body
  expect(show(running)).toContain('0s')
  expect(show(emptyLive())).not.toContain('web_fetch')
  vi.setSystemTime(14_000)
  expect(show(running)).toContain('13s')
})

test('a running turn with nothing on screen yet shows a thinking cue', () => {
  const waiting = [event.snapshot([userEntry(1, 'hello')]), event.runStart(1)].reduce(
    (live, item) => applyEvent(live, item, 1000),
    emptyLive(),
  )
  const html = render(Transcript, { props: { live: waiting, agents: [] } }).body
  expect(html).toContain('考えています')
  expect(html).toContain('data-role="thinking"')
})

test('a streaming reply replaces the thinking cue', () => {
  const streaming = applyEvent(
    emptyLive(),
    event.snapshot([userEntry(1, 'hello')], {
      running: true,
      partial: assistantMessage([block.text('途中')]),
    }),
    1000,
  )
  const html = render(Transcript, { props: { live: streaming, agents: [] } }).body
  expect(html).not.toContain('考えています')
  expect(html).toContain('data-streaming')
})

test('an optimistic send is not a committed user pill', () => {
  const html = render(Transcript, {
    props: {
      live: applyEvent(emptyLive(), event.snapshot([]), 1000),
      agents: [],
      optimistic: [{ requestId: '1', text: 'すぐ届く', phase: 'sending' }],
    },
  }).body
  expect(html).toContain('data-role="outgoing"')
  expect(html).toContain('data-delivery="sending"')
  expect(html).toContain('すぐ届く')
  expect(html).toContain('送信中')
  expect(html).not.toContain('data-role="user"')
})
