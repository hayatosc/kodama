import { expect, test } from 'vite-plus/test'
import { assistantEntry, block, event, toolResultEntry, userEntry } from '#testing/events.js'
import { OPENING_ITEMS, openingTranscriptOf } from './opening.js'
import type { AgentEvent } from '@kodama/agents/protocol'

function snapshot(entries: Parameters<typeof event.snapshot>[0]) {
  const item: AgentEvent = event.snapshot(entries)
  if (item.type !== 'snapshot') throw new Error('expected a snapshot')
  return item
}

test('parses replies for the first paint and leaves the operator’s text alone', () => {
  const { live, prose } = openingTranscriptOf(
    snapshot([userEntry(1, '**質問**'), assistantEntry(2, [block.text('**回答**')])]),
    0,
  )
  expect(live.loaded).toBe(true)
  expect(live.items.map((item) => item.kind)).toEqual(['user', 'assistant'])
  const reply = live.items[1]?.key ?? ''
  expect(Object.keys(prose)).toEqual([reply])
  expect(JSON.stringify(prose[reply])).toContain('"tagName":"strong"')
  expect(JSON.stringify(prose[reply])).not.toContain('"position"')
})

test('keeps only the latest items, and only their tool results', () => {
  const entries = [
    assistantEntry(1, [block.toolCall('old', 'read_file', {})]),
    toolResultEntry(2, 'old', 'read_file', 'old result'),
    ...Array.from({ length: OPENING_ITEMS - 1 }, (_, index) => userEntry(index + 3, `m${index}`)),
    assistantEntry(100, [block.toolCall('new', 'read_file', {})]),
    toolResultEntry(101, 'new', 'read_file', 'new result'),
  ]
  const { live } = openingTranscriptOf(snapshot(entries), 0)
  expect(live.items).toHaveLength(OPENING_ITEMS)
  expect(Object.values(live.tools).map((tool) => tool.result)).toEqual(['new result'])
})
