import { exports } from 'cloudflare:workers'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { ROOT_CONVERSATION_ID, type Harness } from '@earendil-works/pi-durable'
import { expect, it } from 'vite-plus/test'
import { withHarness } from '../../testing/harness.ts'
import { readEvents } from '../../testing/rpc.ts'
import { newAgentId } from '../../testing/management.ts'
import { decodeHistoryPage, isAgentEvent } from '../../events.ts'
import { subscribeEvents } from './events.ts'
import { historyBefore } from './history.ts'
import type { HistoryPage } from '../../protocol.ts'

const TURN = ['user', 'call', 'result', 'reply']

async function appendTurn(harness: Harness, turn: number): Promise<void> {
  const usage = {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  }
  const assistant = {
    role: 'assistant' as const,
    api: 'openai-responses',
    provider: 'openai',
    model: 'gpt-6-luna',
    usage,
    stopReason: 'stop' as const,
    timestamp: 0,
  }
  const toolCallId = `call-${turn}`
  await harness.commit(async (tx) => {
    const append = (kind: string, model: HistoryPage['entries'][number]['model']) =>
      tx.appendEntry(ROOT_CONVERSATION_ID, { kind, data: { turn }, ...(model && { model }) })
    await append('user', [{ role: 'user', content: `Question ${turn}`, timestamp: 0 }])
    await append('call', [
      {
        ...assistant,
        content: [{ type: 'toolCall', id: toolCallId, name: 'read_file', arguments: {} }],
      },
    ])
    await append('result', [
      {
        role: 'toolResult',
        toolCallId,
        toolName: 'read_file',
        content: [{ type: 'text', text: 'ok' }],
        isError: false,
        timestamp: 0,
      },
    ])
    await append('reply', [{ ...assistant, content: [{ type: 'text', text: `Answer ${turn}` }] }])
  }, BACKGROUND_CONTEXT)
}

async function openingSnapshot(harness: Harness) {
  const events = readEvents(await subscribeEvents(harness))
  try {
    const { data } = await events.next()
    if (!isAgentEvent(data) || data.type !== 'snapshot') throw new Error('expected a snapshot')
    return data
  } finally {
    await events.cancel()
  }
}

function pageBefore(harness: Harness, entries: HistoryPage['entries'], limit: number) {
  const before = entries[0]?.id
  if (before === undefined) throw new Error('expected entries')
  return historyBefore(harness, { before, limit })
}

function kindsAndTurns({ entries }: HistoryPage) {
  return entries.map(({ kind, data }) => [kind, data])
}

const wholeTurns = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, index) =>
    TURN.map((kind) => [kind, { turn: from + index }]),
  ).flat()

it('opens a long conversation at its latest entries and pages back to the first one', async () => {
  await withHarness({}, async (harness) => {
    for (let turn = 0; turn < 30; turn++) await appendTurn(harness, turn)
    let history: HistoryPage = await openingSnapshot(harness)
    expect(history.earlier).toBe(true)
    // The latest 50 entries start with the result and the reply of turn 17.
    expect(kindsAndTurns(history)).toEqual([['reply', { turn: 17 }], ...wholeTurns(18, 30)])

    let pages = 0
    while (history.earlier) {
      const page = await pageBefore(harness, history.entries, 30)
      history = { ...page, entries: [...page.entries, ...history.entries] }
      pages++
    }
    expect(pages).toBe(3)
    expect(kindsAndTurns(history)).toEqual(wholeTurns(0, 30))
  })
})

it('keeps going when a page holds nothing but results', async () => {
  await withHarness({}, async (harness) => {
    await appendTurn(harness, 0)
    const { entries, earlier } = await openingSnapshot(harness)
    expect(earlier).toBeUndefined()
    const page = await pageBefore(harness, entries.slice(3), 1)
    expect(kindsAndTurns(page)).toEqual([['result', { turn: 0 }]])
    expect(page.earlier).toBe(true)
  })
})

it('never pages behind the latest compaction', async () => {
  await withHarness({}, async (harness) => {
    for (let turn = 0; turn < 4; turn++) await appendTurn(harness, turn)
    const { entries } = await openingSnapshot(harness)
    const head = entries[4]?.id
    if (head === undefined) throw new Error('expected a second turn')
    await harness.commit(
      (tx) => tx.appendEntry(ROOT_CONVERSATION_ID, { kind: 'compacted', head }),
      BACKGROUND_CONTEXT,
    )
    const page = await pageBefore(harness, entries.slice(12), 100)
    expect(kindsAndTurns(page)).toEqual(wholeTurns(1, 3))
    expect(page.earlier).toBeUndefined()
    expect(await pageBefore(harness, entries.slice(4), 100)).toEqual({ entries: [] })
  })
})

it('serves earlier history over RPC', async () => {
  const agentId = await newAgentId()
  const page = await exports.default.earlierHistory(agentId, { before: 1_000_000 })
  expect(decodeHistoryPage(page)?.earlier).toBeUndefined()
})
