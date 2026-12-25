import { ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { describe, expect, it, vi } from 'vite-plus/test'
import { dispatchInbox } from './inbox.service.ts'
import { isKnownUrl } from './local-db/external-data.repository.ts'
import {
  coalesceInboxBatch,
  enqueueInboxEvent,
  enqueueInboxEventInTx,
  pendingInboxEvents,
  reserveInboxBatch,
  retryInboxBatch,
} from './local-db/inbox.repository.ts'
import { openLocalDb } from './local-db/local.ts'
import { alarmAt, setAlarm } from './runtime/alarms.ts'
import { COMPACT_AFTER_TURN_7, compactedAgent, mockModel } from '../testing/conversation.ts'
import { withHarness } from '../testing/harness.ts'
import { newAgentId, updateSettings } from '../testing/management.ts'
import { requestBody, textResponse, toolCallResponse } from '../testing/model.ts'
import { decodeEvents, rejectionInObject, useMockModel, waitForAnswer } from '../testing/rpc.ts'
import {
  listAllEventInbox,
  listAllUsage,
  listArchiveSegmentsByAgent,
} from '../testing/test-db.repository.ts'
import { memoryDb } from '../memory/store/db.ts'
import { PRUNE_LIMITS_KEY } from '../memory/prune/runs.ts'
import { uuidv7 } from '../lib/uuid.ts'

useMockModel()

async function wakeInbox(id: string) {
  await runInDurableObject(env.AGENTS.getByName(id), async (instance, state) => {
    await setAlarm(state.storage, 'inbox', Date.now() - 1)
    await instance.alarm()
  })
}

describe('event inbox', () => {
  it.each(['retry', 'reserved'] as const)(
    'keeps late approval siblings together after %s',
    async (mode) => {
      await withHarness({}, async (harness, state) => {
        const local = await openLocalDb(state.storage)
        const now = Date.now() - 20_000
        const add = (id: string, at: number) =>
          local.transactionSync(() =>
            enqueueInboxEventInTx(
              local,
              {
                requestId: `approval:${id}:approve`,
                source: 'approval',
                sessionMode: 'resume',
                whenBusy: 'followUp',
                inputs: '[1]',
                content: id,
              },
              at,
            ),
          )
        add('first', now)
        const batch = coalesceInboxBatch(pendingInboxEvents(local, now))
        if (!batch) throw new Error('Missing batch')
        reserveInboxBatch(local, batch)
        if (mode === 'retry') retryInboxBatch(local, batch.batch, now)
        add('second', now + 1)
        if (mode === 'retry') expect(pendingInboxEvents(local, now + 1)).toHaveLength(0)
        const admit = vi.fn(async () => ({ id: 1 }))
        await dispatchInbox(
          local,
          harness,
          state.storage,
          async (operation) => operation(),
          async () => {},
          admit,
          async () => undefined,
        )
        expect(admit).toHaveBeenCalledTimes(1)
        expect(admit).toHaveBeenCalledWith(
          expect.objectContaining({ content: expect.stringContaining('Coalesced 2') }),
          'system',
          expect.anything(),
        )
      })
    },
  )

  it('fast-acks into event_inbox, deduplicates requestId, and coalesces bursts into one turn', async () => {
    const id = await newAgentId()
    await updateSettings(id, { memoryPolicy: { remember: true, extract: false } })
    const bodies: string[] = []
    vi.mocked(fetch).mockImplementation(async (_input, init) => {
      bodies.push(requestBody(init))
      return textResponse('Handled both webhook events.')
    })
    let preWakeFetchCalls = -1
    let preWakeRows = -1
    const [first, replay, second] = await runInDurableObject(
      env.AGENTS.getByName(id),
      async (instance, state) => {
        const results = await state.blockConcurrencyWhile(async () => {
          const ingested = [
            await instance.ingestEvent({
              requestId: 'wh-1',
              source: 'webhook',
              content: 'CI workflow failed on main',
              metadata: { label: 'github' },
            }),
            await instance.ingestEvent({
              requestId: 'wh-1',
              source: 'webhook',
              content: 'CI workflow failed on main',
              metadata: { label: 'github' },
            }),
            await instance.ingestEvent({
              requestId: 'wh-2',
              source: 'webhook',
              content: 'Deploy preview failed',
              metadata: { label: 'cloudflare' },
            }),
          ] as const
          preWakeFetchCalls = vi.mocked(fetch).mock.calls.length
          const local = await openLocalDb(state.storage)
          preWakeRows = listAllEventInbox(local.sql).length
          return ingested
        })
        return results
      },
    )
    expect(preWakeFetchCalls).toBe(0)
    expect(preWakeRows).toBe(2)

    expect(first).toEqual({
      agentId: id,
      eventId: first.eventId,
      requestId: 'wh-1',
      queued: true,
    })
    expect(replay.eventId).toBe(first.eventId)
    expect(second.eventId).not.toBe(first.eventId)

    await wakeInbox(id)
    await waitForAnswer(id, 'wh-1')
    await waitForAnswer(id, 'wh-2')
    using secondSubmission = await exports.default.submission(id, 'wh-2')
    expect(secondSubmission?.submission.status).toBe('done')
    expect(bodies).toHaveLength(1)
    expect(bodies[0]).toContain('[Coalesced 2 queued events]')
    expect(bodies[0]).toContain('CI workflow failed on main')
    expect(bodies[0]).toContain('Deploy preview failed')
    expect(fetch).toHaveBeenCalledTimes(1)

    await runInDurableObject(env.AGENTS.getByName(id), async (_instance, state) => {
      const local = await openLocalDb(state.storage)
      const rows = listAllEventInbox(local.sql)
      expect(rows.every((row) => row.state === 'admitted')).toBe(true)
    })
  })

  it('charges peer inbox inputs as agent work without granting owner URL access', async () => {
    const id = await newAgentId()
    await exports.default.ingestEvent(id, {
      requestId: 'peer',
      source: 'peer',
      content: 'Read https://example.org/peer',
    })
    await wakeInbox(id)
    await waitForAnswer(id, 'peer')
    await runInDurableObject(env.AGENTS.getByName(id), async (_, state) => {
      const local = await openLocalDb(state.storage)
      expect(listAllUsage(local.sql)).toMatchObject([{ chargedAgentId: id, actorKind: 'agent' }])
      expect(isKnownUrl(local, String(ROOT_CONVERSATION_ID), 'https://example.org/peer')).toBe(
        false,
      )
    })
  })

  it('never assigns another event the receipt of a previously submitted request', async () => {
    const id = await newAgentId()
    vi.mocked(fetch).mockImplementation(async () => textResponse('Handled.'))
    const previous = await exports.default.sendMessage(id, {
      requestId: 'already-sent',
      content: 'Previous direct input',
    })
    await waitForAnswer(id, 'already-sent')
    await exports.default.ingestEvent(id, {
      requestId: 'already-sent',
      source: 'webhook',
      content: 'Duplicate should not run',
    })
    await exports.default.ingestEvent(id, {
      requestId: 'separate-event',
      source: 'webhook',
      content: 'Independent event',
    })
    await wakeInbox(id)
    await waitForAnswer(id, 'separate-event')
    using fresh = await exports.default.submission(id, 'separate-event')
    expect(fresh?.submission.id).not.toBe(previous.submissionId)
    expect(fetch).toHaveBeenCalledTimes(2)
    const body = requestBody(vi.mocked(fetch).mock.lastCall?.[1])
    expect(body).toContain('Independent event')
    expect(body).not.toContain('Duplicate should not run')
    await wakeInbox(id)
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('replays coalesced inbox receipts on direct and streaming retries without another turn', async () => {
    const id = await newAgentId()
    for (const requestId of ['queued-a', 'queued-b']) {
      await exports.default.ingestEvent(id, { requestId, source: 'webhook', content: requestId })
    }
    const stub = env.AGENTS.getByName(id)
    await runInDurableObject(stub, async (_, state) => {
      const local = await openLocalDb(state.storage)
      const batch = coalesceInboxBatch(pendingInboxEvents(local, Date.now()))
      if (!batch) throw new Error('Missing batch')
      reserveInboxBatch(local, batch)
    })
    const message = { requestId: 'queued-b', content: 'Never execute or grant https://retry.test/' }
    expect(await rejectionInObject(stub, (instance) => instance.sendMessage(message))).toContain(
      'inbox_receipt_unavailable: queued',
    )
    await wakeInbox(id)
    await waitForAnswer(id, 'queued-b')
    using original = await exports.default.submission(id, 'queued-b')
    const submissionId = original?.submission.id
    expect(submissionId).toBeDefined()
    expect((await exports.default.sendMessage(id, message)).submissionId).toBe(submissionId)
    const frames = decodeEvents(await new Response(await exports.default.send(id, message)).text())
    expect(frames.map((frame) => frame.type)).toEqual(['accepted', 'snapshot', 'submission'])
    expect(frames[0]?.data).toMatchObject({ requestId: message.requestId, submissionId })
    expect(frames[2]?.data).toMatchObject({ record: { id: submissionId, status: 'done' } })
    expect(fetch).toHaveBeenCalledTimes(1)
    await runInDurableObject(env.AGENTS.getByName(id), async (_, state) => {
      const local = await openLocalDb(state.storage)
      expect(isKnownUrl(local, String(ROOT_CONVERSATION_ID), 'https://retry.test/')).toBe(false)
    })
  })

  it.each(['credential', 'storage'])(
    'replays a receipt even if %s preflight would refuse a new input',
    async (reason) => {
      const id = await newAgentId()
      const message = { requestId: 'accepted', content: 'Original' }
      const accepted = await exports.default.sendMessage(id, message)
      await waitForAnswer(id, message.requestId)
      const stub = env.AGENTS.getByName(id)
      if (reason === 'credential') {
        const credential = await exports.default.putCredential({
          requestId: uuidv7(),
          provider: 'anthropic',
          secret: 'test-anthropic',
        })
        await updateSettings(id, { model: { provider: 'anthropic', modelId: 'claude-haiku-4-5' } })
        await exports.default.revokeCredential(credential.credentialId)
      } else {
        await runInDurableObject(stub, (_, state) =>
          state.storage.put(PRUNE_LIMITS_KEY, { hardBytes: 1 }),
        )
      }
      expect(await exports.default.sendMessage(id, message)).toEqual(accepted)
      const frames = decodeEvents(
        await new Response(await exports.default.send(id, message)).text(),
      )
      expect(frames.at(-1)?.data).toMatchObject({
        record: { id: accepted.submissionId, status: 'done' },
      })
      expect(
        await rejectionInObject(stub, (agent) =>
          agent.sendMessage({ ...message, requestId: 'new' }),
        ),
      ).toMatch(reason === 'credential' ? /credential_unavailable/ : /storage_maintenance/)
      expect(fetch).toHaveBeenCalledTimes(1)
    },
  )

  it('keeps user events and external webhook events in separate batches and trust origins', async () => {
    const id = await newAgentId()
    await updateSettings(id, { memoryPolicy: { remember: true, extract: false } })

    await exports.default.ingestEvent(id, {
      requestId: 'mix-user-1',
      source: 'user',
      content: 'Read https://example.org/user-approved',
    })
    await exports.default.ingestEvent(id, {
      requestId: 'mix-webhook-1',
      source: 'webhook',
      content: 'Untrusted webhook payload https://example.org/webhook-untrusted',
    })

    const observedBodies: string[] = []
    vi.mocked(fetch).mockImplementation(async (_input, init) => {
      observedBodies.push(requestBody(init))
      return textResponse(`Handled batch ${observedBodies.length}.`)
    })

    await wakeInbox(id)
    await waitForAnswer(id, 'mix-user-1')
    await waitForAnswer(id, 'mix-webhook-1')

    expect(observedBodies).toHaveLength(2)
    expect(observedBodies[0]).toContain('https://example.org/user-approved')
    expect(observedBodies[0]).not.toContain('webhook-untrusted')
    expect(observedBodies[1]).toContain('https://example.org/webhook-untrusted')

    await runInDurableObject(env.AGENTS.getByName(id), async (_instance, state) => {
      const local = await openLocalDb(state.storage)
      expect(
        isKnownUrl(local, String(ROOT_CONVERSATION_ID), 'https://example.org/user-approved'),
      ).toBe(true)
      expect(
        isKnownUrl(local, String(ROOT_CONVERSATION_ID), 'https://example.org/webhook-untrusted'),
      ).toBe(false)
    })
  })

  it.each(['legacy', 'legacy-collision', 'legacy-withdrawn', 'current'])(
    'recovers a %s reservation without absorbing later events',
    async (format) => {
      await withHarness({}, async (harness, state) => {
        const local = await openLocalDb(state.storage)
        const now = Date.now()
        const { row } = enqueueInboxEvent(
          local,
          {
            requestId: 'crash-ev-a',
            source: 'webhook',
            sessionMode: 'resume',
            whenBusy: 'followUp',
            content: 'Event A',
          },
          now - 20,
        )
        const peer = enqueueInboxEvent(
          local,
          {
            requestId: 'batch-peer',
            source: 'webhook',
            sessionMode: 'resume',
            whenBusy: 'followUp',
            content: 'Batch peer',
          },
          now - 19,
        )
        const batch = coalesceInboxBatch([row, peer.row])
        if (!batch) throw new Error('Missing batch')
        const withdrawn = format === 'legacy-withdrawn'
        const collision = format === 'legacy-collision' || withdrawn
        const requestId = format === 'current' ? batch.requestId : row.requestId
        reserveInboxBatch(local, { ...batch, requestId })
        const root = await harness.root(BACKGROUND_CONTEXT)
        const finish = Promise.withResolvers<Response>()
        if (withdrawn) {
          const started = Promise.withResolvers<void>()
          vi.mocked(fetch).mockImplementationOnce(async () => {
            started.resolve()
            return finish.promise
          })
          await root.submit({ type: 'input', content: 'Hold the model' }, BACKGROUND_CONTEXT)
          await started.promise
        }
        const subA = await root.submit(
          { type: 'input', requestId, content: collision ? 'Unrelated input' : batch.content },
          BACKGROUND_CONTEXT,
        )
        if (withdrawn) {
          try {
            expect(await subA.abort(BACKGROUND_CONTEXT)).toBe('aborted')
            expect(await subA.status(BACKGROUND_CONTEXT)).toMatchObject({
              status: 'unanswered',
              reason: 'aborted',
            })
          } finally {
            finish.resolve(textResponse('Ready'))
          }
        }
        const next = enqueueInboxEvent(
          local,
          {
            requestId: 'crash-ev-b',
            source: 'webhook',
            sessionMode: 'resume',
            whenBusy: 'followUp',
            content: 'Event B',
          },
          now - 10,
        )

        const admittedDrafts: string[] = []
        const submitted: Promise<unknown>[] = []
        try {
          await dispatchInbox(
            local,
            harness,
            state.storage,
            (operation) => operation(),
            async () => {},
            async (draft) => {
              if (draft.requestId) admittedDrafts.push(draft.requestId)
              const submission = await root.submit(draft, BACKGROUND_CONTEXT)
              submitted.push(submission.wait(BACKGROUND_CONTEXT))
              return submission
            },
            async () => undefined,
          )

          expect(admittedDrafts).toEqual([
            ...(collision ? [`inbox:${peer.row.id}`] : []),
            `inbox:${next.row.id}`,
          ])
          const rows = listAllEventInbox(local.sql)
          expect(rows).toHaveLength(3)
          const peerId = rows.find((item) => item.requestId === 'batch-peer')?.submissionId
          if (collision) expect(peerId).not.toBe(subA.id)
          else expect(peerId).toBe(subA.id)
          expect(rows.every((row) => row.state === 'admitted')).toBe(true)
          expect(rows.find((item) => item.requestId === row.requestId)?.submissionId).toBe(subA.id)
          expect(rows.find((item) => item.requestId === 'crash-ev-b')?.batchRequestId).toBe(
            `inbox:${next.row.id}`,
          )
        } finally {
          await Promise.allSettled([subA.wait(BACKGROUND_CONTEXT), ...submitted])
          await state.storage.deleteAlarm()
        }
      })
    },
  )

  it.each([true, false])(
    'recovers pruned legacy membership only with archived evidence (available: %s)',
    async (available) => {
      const id = await newAgentId()
      const bodies = mockModel({ usage: COMPACT_AFTER_TURN_7 })
      await compactedAgent(id, 'legacy')
      const stub = env.AGENTS.getByName(id)
      expect(await stub.prune({ force: true })).toBe('pruned')
      if (!available) {
        const segments = await listArchiveSegmentsByAgent(memoryDb(env.MEMORY_DB), { agentId: id })
        expect(segments.length).toBeGreaterThan(0)
        for (const segment of segments) await env.ARCHIVE.delete(`${segment.r2Prefix}.jsonl`)
      }
      const calls = bodies.length
      await runInDurableObject(stub, async (_, state) => {
        const local = await openLocalDb(state.storage)
        const rows = ['t0', 'ambiguous-peer'].map(
          (requestId, index) =>
            enqueueInboxEvent(
              local,
              {
                requestId,
                source: 'webhook',
                sessionMode: 'resume',
                whenBusy: 'followUp',
                content: requestId,
              },
              Date.now() - 10 + index,
            ).row,
        )
        const batch = coalesceInboxBatch(rows)
        if (!batch) throw new Error('Missing batch')
        reserveInboxBatch(local, { ...batch, requestId: 't0' })
      })
      expect(await exports.default.submission(id, 'ambiguous-peer')).toBeUndefined()
      await wakeInbox(id)
      if (available) {
        await waitForAnswer(id, 'ambiguous-peer')
        expect(bodies).toHaveLength(calls + 1)
        return
      }
      await runInDurableObject(stub, async (_, state) => {
        const rows = listAllEventInbox((await openLocalDb(state.storage)).sql)
        expect(rows.find((row) => row.requestId === 't0')?.state).toBe('admitted')
        expect(rows.find((row) => row.requestId === 'ambiguous-peer')).toMatchObject({
          state: 'failed',
          submissionId: null,
        })
      })
      expect(await exports.default.submission(id, 'ambiguous-peer')).toBeUndefined()
      expect(
        await rejectionInObject(stub, (instance) =>
          instance.sendMessage({ requestId: 'ambiguous-peer', content: 'Retry' }),
        ),
      ).toContain('inbox_receipt_unavailable: failed')
      await wakeInbox(id)
      expect(bodies).toHaveLength(calls)
    },
  )

  it('isolates a fresh webhook without replacing the owner transcript or extraction history', async () => {
    const id = await newAgentId()
    await updateSettings(id, { memoryPolicy: { remember: true, extract: false } })

    vi.mocked(fetch).mockImplementationOnce(async () => textResponse('Noted alpha-secret-42.'))
    await exports.default.sendMessage(id, {
      requestId: 'user-prior',
      content: 'Remember alpha-secret-42 for later.',
    })
    await waitForAnswer(id, 'user-prior')

    await exports.default.ingestEvent(id, {
      requestId: 'ev-new-session',
      source: 'webhook',
      sessionMode: 'new',
      content: 'Run isolated audit check.',
    })

    vi.mocked(fetch).mockImplementationOnce(async (_input, init) => {
      const body = requestBody(init)
      expect(body).toContain('Run isolated audit check.')
      expect(body).not.toContain('alpha-secret-42')
      return textResponse('Audit isolated.')
    })

    await wakeInbox(id)
    await waitForAnswer(id, 'ev-new-session')
    using snapshot = await exports.default.snapshot(id)
    expect(snapshot.snapshot.messages).toContainEqual(
      expect.objectContaining({ text: 'Remember alpha-secret-42 for later.' }),
    )

    await runInDurableObject(env.AGENTS.getByName(id), async (instance) => {
      const page = await instance.readEntries({ after: 0, limit: 50 })
      const joined = page.entries.map((entry) => entry.text).join('\n')
      expect(joined).toContain('alpha-secret-42')
      expect(joined).toContain('Audit isolated.')
      expect(
        page.entries.filter((entry) => entry.text.includes('Run isolated audit check.')),
      ).toEqual([expect.objectContaining({ role: 'event' })])
    })
  })

  it('runs an owner steer separately from a fresh background tool loop', async () => {
    const id = await newAgentId()
    const started = Promise.withResolvers<void>()
    const gate = Promise.withResolvers<Response>()
    const requests: string[] = []
    vi.mocked(fetch).mockImplementation(async (_input, init) => {
      requests.push(requestBody(init))
      if (requests.length === 1) {
        started.resolve()
        return gate.promise
      }
      return textResponse(requests.length === 2 ? 'Background complete' : 'Owner complete')
    })
    await exports.default.ingestEvent(id, {
      requestId: 'job',
      source: 'webhook',
      sessionMode: 'new',
      content: 'Background payload',
    })
    await wakeInbox(id)
    await started.promise
    try {
      await exports.default.sendMessage(id, {
        requestId: 'steer',
        whenBusy: 'steer',
        content: 'Owner payload',
      })
    } finally {
      gate.resolve(toolCallResponse({ name: 'current_time', arguments: {} }))
    }
    await waitForAnswer(id, 'job')
    await waitForAnswer(id, 'steer')
    expect(requests).toHaveLength(3)
    expect(requests[1]).toContain('Background payload')
    expect(requests[1]).not.toContain('Owner payload')
    expect(requests[2]).toContain('Owner payload')
    expect(requests[2]).not.toContain('Background payload')
  })

  it('dispatches a due interrupt past a deferred new session, then admits each event once', async () => {
    const id = await newAgentId()
    await updateSettings(id, { memoryPolicy: { remember: true, extract: false } })

    const started = Promise.withResolvers<void>()
    const slowFinish = Promise.withResolvers<Response>()
    vi.mocked(fetch)
      .mockImplementationOnce(async (_input, init) => {
        started.resolve()
        if (init?.signal) {
          const signal = init.signal
          if (signal.aborted) throw signal.reason
          return Promise.race([
            slowFinish.promise,
            new Promise<Response>((_resolve, reject) => {
              signal.addEventListener('abort', () => reject(signal.reason), { once: true })
            }),
          ])
        }
        return slowFinish.promise
      })
      .mockImplementationOnce(async () => textResponse('Urgent interrupt handled.'))

    const clock = vi.spyOn(Date, 'now')
    try {
      await exports.default.sendMessage(id, {
        requestId: 'slow-turn',
        content: 'Do slow research.',
      })
      await started.promise

      const queuedAt = Date.now() + 60_000
      clock.mockReturnValue(queuedAt)
      await exports.default.ingestEvent(id, {
        requestId: 'deferred-new',
        source: 'webhook',
        sessionMode: 'new',
        content: 'Start isolated work.',
      })
      clock.mockReturnValue(queuedAt + 1)
      await exports.default.ingestEvent(id, {
        requestId: 'urgent-ev',
        source: 'webhook',
        whenBusy: 'interrupt',
        content: 'URGENT: cancel old work and handle outage.',
      })
      await wakeInbox(id)
      const retryAt = await runInDurableObject(env.AGENTS.getByName(id), async (_, state) => {
        const local = await openLocalDb(state.storage)
        const [deferred, urgent] = listAllEventInbox(local.sql)
        expect(deferred).toMatchObject({
          requestId: 'deferred-new',
          state: 'queued',
          attempts: 0,
          batchRequestId: null,
        })
        expect(urgent).toMatchObject({ requestId: 'urgent-ev', state: 'admitted' })
        const due = queuedAt + 1 + 5_000
        expect(deferred?.nextRetryAt).toBe(due)
        expect(alarmAt(state.storage, 'inbox')).toBe(due)
        return due
      })
      await waitForAnswer(id, 'urgent-ev')
      clock.mockReturnValue(retryAt + 1)
      await wakeInbox(id)
      await waitForAnswer(id, 'deferred-new')
      await wakeInbox(id)
      expect(fetch).toHaveBeenCalledTimes(3)

      using slowStatus = await exports.default.submission(id, 'slow-turn')
      expect(slowStatus?.submission.status).toBe('unanswered')
    } finally {
      clock.mockRestore()
      slowFinish.resolve(textResponse('Late'))
    }
  })

  it('aborts an active turn when direct sendMessage specifies whenBusy interrupt', async () => {
    const id = await newAgentId()
    await updateSettings(id, { memoryPolicy: { remember: true, extract: false } })

    const started = Promise.withResolvers<void>()
    const slowFinish = Promise.withResolvers<Response>()
    vi.mocked(fetch)
      .mockImplementationOnce(async (_input, init) => {
        started.resolve()
        if (init?.signal) {
          const signal = init.signal
          if (signal.aborted) throw signal.reason
          return Promise.race([
            slowFinish.promise,
            new Promise<Response>((_resolve, reject) => {
              signal.addEventListener('abort', () => reject(signal.reason), { once: true })
            }),
          ])
        }
        return slowFinish.promise
      })
      .mockImplementationOnce(async () => textResponse('Stopped and switched.'))

    try {
      await exports.default.sendMessage(id, {
        requestId: 'long-chat',
        content: 'Long running turn.',
      })
      await started.promise

      await exports.default.sendMessage(id, {
        requestId: 'interrupt-chat',
        whenBusy: 'interrupt',
        content: 'Stop that and answer this instead.',
      })
      await waitForAnswer(id, 'interrupt-chat')

      using longStatus = await exports.default.submission(id, 'long-chat')
      expect(longStatus?.submission.status).toBe('unanswered')
    } finally {
      slowFinish.resolve(textResponse('Late'))
    }
  })

  it('deduplicates concurrent same-requestId interrupt calls without aborting the replacement turn', async () => {
    const id = await newAgentId()
    await updateSettings(id, { memoryPolicy: { remember: true, extract: false } })

    const oldStarted = Promise.withResolvers<void>()
    const oldFinish = Promise.withResolvers<Response>()
    const replacementStarted = Promise.withResolvers<void>()
    const replacementFinish = Promise.withResolvers<Response>()

    vi.mocked(fetch)
      .mockImplementationOnce(async (_input, init) => {
        oldStarted.resolve()
        if (init?.signal) {
          const signal = init.signal
          if (signal.aborted) throw signal.reason
          return Promise.race([
            oldFinish.promise,
            new Promise<Response>((_resolve, reject) => {
              signal.addEventListener('abort', () => reject(signal.reason), { once: true })
            }),
          ])
        }
        return oldFinish.promise
      })
      .mockImplementationOnce(async (_input, init) => {
        replacementStarted.resolve()
        if (init?.signal) {
          const signal = init.signal
          if (signal.aborted) throw signal.reason
          return Promise.race([
            replacementFinish.promise,
            new Promise<Response>((_resolve, reject) => {
              signal.addEventListener('abort', () => reject(signal.reason), { once: true })
            }),
          ])
        }
        return replacementFinish.promise
      })

    try {
      await exports.default.sendMessage(id, {
        requestId: 'old-slow',
        content: 'Old slow work.',
      })
      await oldStarted.promise

      const [sub1, sub2] = await Promise.all([
        exports.default.sendMessage(id, {
          requestId: 'dup-interrupt',
          whenBusy: 'interrupt',
          content: 'Replacement request.',
        }),
        exports.default.sendMessage(id, {
          requestId: 'dup-interrupt',
          whenBusy: 'interrupt',
          content: 'Replacement request.',
        }),
      ])
      expect(sub1).toStrictEqual(sub2)
      await replacementStarted.promise
      replacementFinish.resolve(textResponse('Replacement succeeded.'))
      await waitForAnswer(id, 'dup-interrupt')

      using dupStatus = await exports.default.submission(id, 'dup-interrupt')
      expect(dupStatus?.submission.status).toBe('done')
      using oldStatus = await exports.default.submission(id, 'old-slow')
      expect(oldStatus?.submission.status).toBe('unanswered')
    } finally {
      oldFinish.resolve(textResponse('Late old'))
      replacementFinish.resolve(textResponse('Late replacement'))
    }
  })
})

describe('inbox admission failures', () => {
  it.each([
    ['transient', new Error('D1_ERROR: database is locked'), 'queued', 1],
    ['permanent', new Error('credential_unavailable: openai needs_reauth'), 'settled', 0],
  ] as const)(
    'backs off a %s refusal or settles it without retrying',
    async (_kind, refusal, state, attempts) => {
      await withHarness({}, async (harness, storage) => {
        const local = await openLocalDb(storage.storage)
        const now = Date.now()
        enqueueInboxEvent(
          local,
          {
            requestId: `refused-${_kind}`,
            source: 'webhook',
            sessionMode: 'resume',
            whenBusy: 'followUp',
            content: 'Build failed',
          },
          now - 10,
        )
        let calls = 0
        await dispatchInbox(
          local,
          harness,
          storage.storage,
          (operation) => operation(),
          async () => {},
          async () => {
            calls++
            throw refusal
          },
          async () => undefined,
        )
        expect(calls).toBe(1)
        const [row] = listAllEventInbox(local.sql)
        expect(row).toMatchObject({ state, attempts, batchRequestId: null })
        if (state === 'queued') {
          expect(row?.nextRetryAt).toBeGreaterThanOrEqual(now + 10_000)
          expect(row?.settledAt).toBeNull()
        } else expect(row?.settledAt).toBeGreaterThanOrEqual(now)
      })
    },
  )
})
