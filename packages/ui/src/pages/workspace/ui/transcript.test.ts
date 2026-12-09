/** The retained tool clock as the workspace renders a conversation again. @module */
import { render } from 'svelte/server'
import { afterEach, expect, test, vi } from 'vite-plus/test'
import { assistantEntry, block, event } from '#testing/events.js'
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
