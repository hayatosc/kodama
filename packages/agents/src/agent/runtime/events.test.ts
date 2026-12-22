import { runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { AgentDoc, configure, ROOT_CONVERSATION_ID, type Harness } from '@earendil-works/pi-durable'
import { expect, it, vi } from 'vite-plus/test'
import { withHarness } from '../../testing/harness.ts'
import { createAgentOptions } from '../config.ts'
import { openHarness } from './harness.ts'
import { watchEvents } from './agent-events.ts'
import { sendEvents, subscribeEvents } from './events.ts'
import { newAgentId } from '../../testing/management.ts'
import { toolCallResponse } from '../../testing/model.ts'
import { PRUNE_LIMITS_KEY } from '../../memory/prune/runs.ts'
import { STORAGE_MAINTENANCE_ERROR } from './pruning.ts'
import {
  decodeEvents,
  modelResponse,
  modelResponseText,
  readEvents,
  useMockModel,
  waitForAnswer,
} from '../../testing/rpc.ts'

useMockModel()

it('does not wait for a view when a document is created and retired in one commit', async () => {
  await withHarness({}, async (harness) => {
    const id = ROOT_CONVERSATION_ID
    await harness.commit((tx) => tx.retireDoc(AgentDoc, id), BACKGROUND_CONTEXT)
    const stream = await watchEvents(harness, id, BACKGROUND_CONTEXT)
    try {
      const events: string[] = []
      stream.start(async (batch) => {
        events.push(...batch.map((event) => event.type))
      })
      await harness.commit(async (tx) => {
        await configure(tx, id, { instructions: 'transient' })
        await tx.retireDoc(AgentDoc, id)
      }, BACKGROUND_CONTEXT)
      await appendBatch(harness, ['after'], '')
      expect(events).toEqual(['entry_appended'])
    } finally {
      await stream.stop()
    }
  })
})

it('delivers an operator stop during attachment once, after its input, and replays it on reconnect', async () => {
  const id = await newAgentId()
  await runInDurableObject(env.AGENTS.getByName(id), async (_, state) => {
    const harness = await openHarness(state, createAgentOptions(env), async () => {})
    try {
      const observe = harness.observeConversation.bind(harness)
      using attachment = vi
        .spyOn(harness, 'observeConversation')
        .mockImplementationOnce(async (...args) => {
          const initial = await observe(...args)
          await harness.commit(async (tx) => {
            const entry = await tx.appendEntry(ROOT_CONVERSATION_ID, {
              kind: 'kodama.operator-message',
              model: [{ role: 'user', content: 'Stop this', timestamp: Date.now() }],
            })
            await tx.createSubmission({
              conversationId: ROOT_CONVERSATION_ID,
              type: 'input',
              entry: entry.id,
              status: 'unanswered',
              reason: 'aborted',
            })
          }, BACKGROUND_CONTEXT)
          return initial
        })
      const readUntilMarker = async () => {
        const stream = readEvents(await subscribeEvents(harness))
        try {
          await appendBatch(harness, ['marker'], '')
          const events: string[] = []
          while (events.at(-1) !== 'entry_appended') events.push((await stream.next()).type)
          return events
        } finally {
          await stream.cancel()
        }
      }
      expect(await readUntilMarker()).toEqual([
        'snapshot',
        'message_start',
        'message_end',
        'submission',
        'entry_appended',
      ])
      expect(attachment).toHaveBeenCalledOnce()
      expect(await readUntilMarker()).toEqual(['snapshot', 'submission', 'entry_appended'])
    } finally {
      await harness.close(BACKGROUND_CONTEXT)
    }
  })
})

it('replays a confirmed model failure on reconnect until a later input settles', async () => {
  const id = await newAgentId()
  await runInDurableObject(env.AGENTS.getByName(id), async (_, state) => {
    const harness = await openHarness(state, createAgentOptions(env), async () => {})
    try {
      const commit = (reason: 'model_error' | 'aborted') =>
        harness.commit(async (tx) => {
          const entry = await tx.appendEntry(ROOT_CONVERSATION_ID, {
            kind: 'kodama.scheduled-message',
            data: { taskId: 'report', nominalAt: 123, hop: 0 },
            model: [{ role: 'user', content: 'Scheduled report', timestamp: Date.now() }],
          })
          await tx.createSubmission({
            conversationId: ROOT_CONVERSATION_ID,
            type: 'input',
            entry: entry.id,
            status: 'unanswered',
            reason,
          })
        }, BACKGROUND_CONTEXT)
      const afterSnapshot = async () => {
        const stream = readEvents(await subscribeEvents(harness))
        try {
          await appendBatch(harness, ['marker'], '')
          expect((await stream.next()).type).toBe('snapshot')
          return await stream.next()
        } finally {
          await stream.cancel()
        }
      }
      await commit('model_error')
      expect(await afterSnapshot()).toMatchObject({
        type: 'submission',
        data: { record: { status: 'unanswered', reason: 'model_error' } },
      })
      await commit('aborted')
      expect((await afterSnapshot()).type).toBe('entry_appended')
    } finally {
      await harness.close(BACKGROUND_CONTEXT)
    }
  })
})

it.each(['views first', 'commits first'])(
  'pairs successive conversation changes and viewless submissions during attachment (%s)',
  async (order) => {
    await withHarness({}, async (harness) => {
      const pending: (() => void)[] = []
      const follow = harness.followCommits.bind(harness)
      const observe = harness.observeConversation.bind(harness)
      const submit = (requestId: string, instructions?: string) =>
        harness.commit(async (tx) => {
          if (instructions) await configure(tx, ROOT_CONVERSATION_ID, { instructions })
          await tx.createSubmission({
            type: 'input',
            status: 'queued',
            conversationId: ROOT_CONVERSATION_ID,
            requestId,
          })
        }, BACKGROUND_CONTEXT)
      using commits = vi.spyOn(harness, 'followCommits').mockImplementationOnce((listener) =>
        follow((...args) => {
          if (order === 'views first') pending.push(() => listener(...args))
          else listener(...args)
        }),
      )
      using attachment = vi
        .spyOn(harness, 'observeConversation')
        .mockImplementationOnce(async (id, observer, context) => {
          await submit('early')
          await submit('reflected', 'initial')
          const initial = await observe(
            id,
            {
              ...observer,
              advance(...args) {
                if (order === 'commits first') pending.push(() => observer.advance(...args))
                else observer.advance(...args)
              },
            },
            context,
          )
          await submit('one', 'first')
          await submit('between')
          await submit('two', 'second')
          for (const notify of pending.splice(0)) notify()
          return initial
        })
      const stream = await watchEvents(harness, ROOT_CONVERSATION_ID, BACKGROUND_CONTEXT)
      try {
        const batches: unknown[][] = []
        stream.start(async (events) => {
          batches.push(
            events.map((event) => {
              if (event.type === 'submission') return event.record.requestId
              if (event.type === 'agent_changed') return event.agent.instructions
              return event.type
            }),
          )
        })
        expect(attachment).toHaveBeenCalledOnce()
        expect(commits).toHaveBeenCalledOnce()
        expect(stream.snapshot.agent.instructions).toBe('initial')
        await submit('three', 'third')
        await submit('last')
        for (const notify of pending.splice(0)) notify()
        await expect.poll(() => batches.at(-1)).toEqual(['last'])
        expect(batches).toEqual([
          ['early'],
          ['reflected'],
          ['one', 'first'],
          ['between'],
          ['two', 'second'],
          ['three', 'third'],
          ['last'],
        ])
      } finally {
        await stream.stop()
      }
    })
  },
)

it('delivers commits made during attachment exactly once after the initial snapshot', async () => {
  await withHarness({}, async (harness) => {
    const append = (kind: string) =>
      harness.commit((tx) => tx.appendEntry(ROOT_CONVERSATION_ID, { kind }), BACKGROUND_CONTEXT)
    const observe = harness.observeConversation.bind(harness)
    using attachment = vi
      .spyOn(harness, 'observeConversation')
      .mockImplementationOnce(async (...args) => {
        await append('before')
        const initial = await observe(...args)
        await append('during-1')
        await append('during-2')
        return initial
      })
    const stream = await watchEvents(harness, ROOT_CONVERSATION_ID, BACKGROUND_CONTEXT)
    try {
      const seen = stream.snapshot.entries.map((entry) => entry.kind)
      const drained = Promise.withResolvers<void>()
      stream.start(async (events) => {
        for (const event of events) {
          if (event.type !== 'entry_appended') continue
          seen.push(event.entry.kind)
          if (event.entry.kind === 'after') drained.resolve()
        }
      })
      await append('after')
      await drained.promise
      expect(attachment).toHaveBeenCalledOnce()
      expect(seen).toEqual(['before', 'during-1', 'during-2', 'after'])
    } finally {
      await stream.stop()
    }
  })
})

async function appendBatch(
  harness: Harness,
  kinds: readonly string[],
  text: string,
): Promise<void> {
  for (const kind of kinds) {
    await harness.commit(
      (tx) => tx.appendEntry(ROOT_CONVERSATION_ID, { kind, data: { text } }),
      BACKGROUND_CONTEXT,
    )
  }
}

it('drains successive bursts of replies in full while the reader pauses between them', async () => {
  await withHarness({}, async (harness) => {
    const events = readEvents(await subscribeEvents(harness))
    const text = '文'.repeat(40_000)
    try {
      expect((await events.next()).type).toBe('snapshot')
      for (let burst = 0; burst < 3; burst++) {
        const kinds = Array.from({ length: 14 }, (_, i) => `entry-${burst}-${i}`)
        await appendBatch(harness, kinds, text)
        for (const kind of kinds) {
          expect(await events.next()).toMatchObject({
            type: 'entry_appended',
            data: { entry: { kind, data: { text } } },
          })
        }
      }
    } finally {
      await events.cancel()
    }
  })
})

it.each([
  { count: 300, text: '' },
  { count: 36, text: '文'.repeat(42_000) },
])(
  'disconnects only the stalled subscriber after $count buffered commits',
  async ({ count, text }) => {
    await withHarness({}, async (harness) => {
      const reader = (await subscribeEvents(harness)).getReader()
      const active = await watchEvents(harness, ROOT_CONVERSATION_ID, BACKGROUND_CONTEXT)
      const seen: string[] = []
      const kinds = Array.from({ length: count }, (_, i) => `entry-${i}`)
      const failed = vi.fn()
      void reader.closed.catch(failed)
      try {
        await reader.read()
        active.start(async (events) => {
          for (const event of events)
            if (event.type === 'entry_appended') seen.push(event.entry.kind)
        })
        await appendBatch(harness, kinds, text)
        expect(seen).toEqual(kinds)
        expect(failed).toHaveBeenCalledOnce()
        await expect(reader.read()).rejects.toThrow('Agent event subscription failed')
        const reconnect = await watchEvents(harness, ROOT_CONVERSATION_ID, BACKGROUND_CONTEXT)
        try {
          expect(reconnect.snapshot.entries.at(-1)?.kind).toBe(kinds.at(-1))
        } finally {
          await reconnect.stop()
        }
      } finally {
        if (!failed.mock.calls.length) await reader.cancel()
        await active.stop()
      }
    })
  },
)

it('replays the original answer outside the latest conversation window without a model call', async () => {
  await withHarness({}, async (harness) => {
    const root = await harness.root(BACKGROUND_CONTEXT)
    const draft = { type: 'input' as const, requestId: 'past', content: 'Hello' }
    const submit = () => root.submit(draft, BACKGROUND_CONTEXT)
    await (await submit()).wait(BACKGROUND_CONTEXT)
    await harness.commit(async (tx) => {
      for (let i = 0; i < 51; i++) await tx.appendEntry(ROOT_CONVERSATION_ID, { kind: 'later' })
    }, BACKGROUND_CONTEXT)
    using inspect = vi.spyOn(harness, 'inspect')
    using observe = vi.spyOn(harness, 'observeConversation')
    const stream = await sendEvents(harness, draft.requestId, submit)
    const events = decodeEvents(await new Response(stream).text())
    expect(events.map((event) => event.type)).toEqual(['accepted', 'snapshot', 'submission'])
    expect(JSON.stringify(events[1])).toContain('Hello from Kodama')
    expect(fetch).toHaveBeenCalledOnce()
    expect(observe).toHaveBeenCalledOnce()
    expect(inspect).not.toHaveBeenCalled()
  })
})

it('reports initial snapshot delivery failures and detaches the failed subscription', async () => {
  await withHarness({}, async (harness) => {
    const observe = harness.observeConversation.bind(harness)
    const detached = vi.fn()
    using observation = vi
      .spyOn(harness, 'observeConversation')
      .mockImplementationOnce(async (...args) => {
        const original = await observe(...args)
        return {
          ...original,
          value: {
            ...original.value,
            docs: { ...original.value.docs, 'pi.inbox': { items: [{ id: 1, mode: 'followUp' }] } },
          },
          detach() {
            detached()
            original.detach()
          },
        }
      })
    const stream = await subscribeEvents(harness)
    using snapshot = vi
      .spyOn(harness, 'snapshot')
      .mockRejectedValueOnce(new Error('inbox read failed'))
    const reader = stream.getReader()
    await expect(reader.read()).rejects.toThrow('Agent event subscription failed')
    expect(observation).toHaveBeenCalledOnce()
    expect(snapshot).toHaveBeenCalledOnce()
    expect(detached).toHaveBeenCalledOnce()
  })
})

it('streams an initial snapshot', async () => {
  const stream = await exports.default.subscribe(await newAgentId())
  const reader = stream.getReader()
  try {
    const chunk = await reader.read()
    expect(new TextDecoder().decode(chunk.value)).toContain('event: snapshot')
  } finally {
    await reader.cancel()
  }
})

it('streams generation, completion and reconnect state without polling', async () => {
  const agentId = await newAgentId()
  const events = readEvents(await exports.default.subscribe(agentId))
  const other = readEvents(await exports.default.subscribe(agentId))
  const allowCompletion = Promise.withResolvers<void>()
  let sawPartialBeforeCompletion = false
  let providerCompleted = false
  try {
    expect((await events.next()).type).toBe('snapshot')
    expect((await other.next()).type).toBe('snapshot')
    await other.cancel()
    const body = modelResponseText()
    const boundary = body.indexOf('event: response.output_item.done')
    let sentSecondDelta = false
    vi.mocked(fetch).mockImplementation(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                new TextEncoder().encode(
                  body.slice(0, boundary).replace('"delta":"Hello from Kodama"', '"delta":"Hello"'),
                ),
              )
            },
            async pull(controller) {
              await new Promise((resolve) => setTimeout(resolve, 200))
              if (!sentSecondDelta) {
                sentSecondDelta = true
                controller.enqueue(
                  new TextEncoder().encode(
                    'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","output_index":0,"content_index":0,"delta":" from Kodama"}\n\n',
                  ),
                )
              } else {
                await allowCompletion.promise
                providerCompleted = true
                controller.enqueue(new TextEncoder().encode(body.slice(boundary)))
                controller.close()
              }
            },
          }),
          { headers: { 'Content-Type': 'text/event-stream' } },
        ),
    )
    const chat = new Response(
      await exports.default.send(agentId, { requestId: 'sse', content: 'Produce a greeting.' }),
    ).text()
    const received: string[] = []
    const [chatBody] = await Promise.all([
      chat,
      (async () => {
        let event = await events.next()
        while (event.type !== 'submission' || !JSON.stringify(event.data).includes('"done"')) {
          received.push(event.type)
          if (
            !providerCompleted &&
            event.type === 'message_update' &&
            JSON.stringify(event.data).includes(' from Kodama')
          ) {
            sawPartialBeforeCompletion = true
            allowCompletion.resolve()
          }
          event = await events.next()
        }
      })(),
    ])
    expect(sawPartialBeforeCompletion).toBe(true)
    const chatEvents = decodeEvents(chatBody)
    expect(chatEvents.map((event) => event.type)).toContain('message_end')
    expect(chatEvents.at(-1)).toMatchObject({
      type: 'submission',
      data: { record: { status: 'done' } },
    })
    expect(received).toContain('message_start')
    expect(received).toContain('message_end')
    expect(received.filter((type) => type === 'turn_end')).toHaveLength(1)
    await events.cancel()
    const reconnect = readEvents(await exports.default.subscribe(agentId))
    try {
      const initial = await reconnect.next()
      expect(initial.type).toBe('snapshot')
      expect(JSON.stringify(initial.data)).toContain('Hello from Kodama')
    } finally {
      await reconnect.cancel()
    }
  } finally {
    allowCompletion.resolve()
    await events.cancel()
    await other.cancel()
  }
})

it('sends and streams to completion in one RPC, including completed retries', async () => {
  const agentId = await newAgentId()
  const message = { requestId: 'unified', content: 'Hello' }
  const events = decodeEvents(
    await new Response(await exports.default.send(agentId, message)).text(),
  )
  expect(events[0]).toMatchObject({ type: 'accepted', data: { requestId: 'unified' } })
  expect(events.at(-1)).toMatchObject({
    type: 'submission',
    data: { record: { requestId: 'unified', status: 'done' } },
  })
  expect(JSON.stringify(events)).toContain('Hello from Kodama')
  const calls = vi.mocked(fetch).mock.calls.length
  const retry = decodeEvents(
    await new Response(await exports.default.send(agentId, message)).text(),
  )
  expect(retry.map((event) => event.type)).toEqual(['accepted', 'snapshot', 'submission'])
  expect(retry[1]).toMatchObject({
    data: {
      entries: expect.arrayContaining([
        expect.objectContaining({
          kind: 'kodama.operator-message',
          data: { requestId: message.requestId },
        }),
      ]),
    },
  })
  expect(JSON.stringify(retry)).toContain('Hello from Kodama')
  expect(vi.mocked(fetch).mock.calls.length).toBe(calls)
})

it.each([undefined, 'followUp', 'steer'] as const)(
  'preserves the requested busy mode %s through streaming RPC',
  async (whenBusy) => {
    const agentId = await newAgentId()
    const started = Promise.withResolvers<void>()
    const response = Promise.withResolvers<Response>()
    vi.mocked(fetch).mockImplementationOnce(async () => {
      started.resolve()
      return response.promise
    })
    await exports.default.sendMessage(agentId, { requestId: 'first', content: 'First' })
    await started.promise
    try {
      const stream = await exports.default.send(agentId, {
        requestId: 'second',
        content: 'Second',
        ...(whenBusy === undefined ? {} : { whenBusy }),
      })
      const events = readEvents(stream)
      try {
        expect((await events.next()).type).toBe('accepted')
        const observer = readEvents(await exports.default.subscribe(agentId))
        try {
          expect(await observer.next()).toMatchObject({
            type: 'snapshot',
            data: { inbox: [expect.objectContaining({ mode: whenBusy ?? 'followUp' })] },
          })
        } finally {
          await observer.cancel()
        }
      } finally {
        await events.cancel()
      }
    } finally {
      response.resolve(modelResponse())
    }
    await waitForAnswer(agentId, 'first')
    await waitForAnswer(agentId, 'second')
  },
)

it('streams the answer when a post-tool boundary adopts a steer into the running turn', async () => {
  const id = await newAgentId()
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<Response>()
  vi.mocked(fetch)
    .mockImplementationOnce(async () => {
      started.resolve()
      return release.promise
    })
    .mockImplementationOnce(async () => modelResponse('answer-after-steering'))
  await exports.default.sendMessage(id, { requestId: 'first', content: 'Time?' })
  await started.promise
  let body: Promise<string>
  try {
    body = new Response(
      await exports.default.send(id, {
        requestId: 'steered',
        content: 'Answer in UTC',
        whenBusy: 'steer',
      }),
    ).text()
  } finally {
    release.resolve(toolCallResponse({ name: 'current_time', arguments: {} }))
  }
  const events = decodeEvents(await body)
  expect(
    events
      .filter((event) => event.type === 'message_end')
      .map((event) => JSON.stringify(event.data))
      .join(' '),
  ).toContain('answer-after-steering')
  expect(events.at(-1)).toMatchObject({
    type: 'submission',
    data: { record: { requestId: 'steered', status: 'done' } },
  })
})

it('isolates queued send streams and closes each at its own terminal submission', async () => {
  const agentId = await newAgentId()
  let calls = 0
  vi.mocked(fetch).mockImplementation(async () => {
    calls += 1
    await new Promise((resolve) => setTimeout(resolve, 100))
    return modelResponse(`answer-${calls}`)
  })
  const first = await exports.default.send(agentId, { requestId: 'first', content: 'First' })
  const second = await exports.default.send(agentId, { requestId: 'second', content: 'Second' })
  const results = await Promise.all([new Response(first).text(), new Response(second).text()])
  const firstEvents = decodeEvents(results[0] ?? '').filter((event) => event.type !== 'snapshot')
  const secondEvents = decodeEvents(results[1] ?? '').filter((event) => event.type !== 'snapshot')
  expect(JSON.stringify(firstEvents)).toContain('answer-1')
  expect(JSON.stringify(firstEvents)).not.toContain('answer-2')
  expect(JSON.stringify(secondEvents)).toContain('answer-2')
  expect(JSON.stringify(secondEvents)).not.toContain('answer-1')
  expect(firstEvents.at(-1)).toMatchObject({
    data: { record: { requestId: 'first', status: 'done' } },
  })
  expect(secondEvents.at(-1)).toMatchObject({
    data: { record: { requestId: 'second', status: 'done' } },
  })
})

it('closes a send stream with an unanswered receipt on provider failure', async () => {
  vi.mocked(fetch).mockResolvedValue(new Response('Unauthorized', { status: 401 }))
  const stream = await exports.default.send(await newAgentId(), {
    requestId: 'failed',
    content: 'Hello',
  })
  const events = decodeEvents(await new Response(stream).text())
  expect(events.at(-1)).toMatchObject({
    type: 'submission',
    data: { record: { status: 'unanswered' } },
  })
})

it('returns no stream when admission fails, and later streams still open', async () => {
  const agentId = await newAgentId()
  const stub = env.AGENTS.getByName(agentId)
  await runInDurableObject(stub, (_i, state) =>
    state.storage.put(PRUNE_LIMITS_KEY, { hardBytes: 0 }),
  )

  const refused = await runInDurableObject(stub, async (instance) => {
    try {
      const stream = await instance.send({ requestId: 'refused', content: 'Hello' })
      await stream.cancel()
      return ''
    } catch (error) {
      return String(error)
    }
  })

  expect(refused).toContain(STORAGE_MAINTENANCE_ERROR)
  const events = readEvents(await exports.default.subscribe(agentId))
  try {
    expect((await events.next()).type).toBe('snapshot')
  } finally {
    await events.cancel()
  }
})
