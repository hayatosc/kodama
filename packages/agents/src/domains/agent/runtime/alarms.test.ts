import { uuidv7 } from '../../../shared/uuid.ts'
import { runInDurableObject, evictDurableObject, runDurableObjectAlarm } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import {
  setAlarm,
  claimDueAlarms,
  acknowledgeAlarm,
  dispatchAlarms,
  refreshRecovery,
} from './alarms.ts'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { Harness } from '@earendil-works/pi-durable'
import type { Conversation } from '@earendil-works/pi-durable'
import { openDurableObjectSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/cloudflare'
import { testCredentialStore } from '../../../testing/credentials.ts'
import { createAgentOptions } from '../config.ts'
import { decodeEvents, modelResponse, useMockModel, waitForAnswer } from '../../../testing/rpc.ts'
import { newAgentId, updateSettings } from '../../../testing/management.ts'

afterEach(() => vi.restoreAllMocks())

describe('alarm schedule', () => {
  it('dispatches artifact, contact and schedule purposes without dropping existing maintenance', async () => {
    const stub = env.AGENTS.getByName(await newAgentId())
    await stub.getConfig()
    const purposes = [
      'recovery',
      'schedule',
      'contact',
      'extract',
      'jobs',
      'prune',
      'artifacts',
      'chat-archive',
    ] as const
    await runInDurableObject(stub, async (_, state) => {
      const now = Date.now() + 100_000
      for (const purpose of purposes) await setAlarm(state.storage, purpose, now)
      const handled: string[] = []
      await dispatchAlarms(state.storage, now, async (purpose) => {
        handled.push(purpose)
      })
      expect(handled).toEqual(purposes)
      expect(await state.storage.getAlarm()).toBeNull()
    })
  })

  it('keeps one alarm at the earliest purpose and clears only the purpose it is told to', async () => {
    const stub = env.AGENTS.getByName(uuidv7())
    const now = Date.now()

    const alarms = await runInDurableObject(stub, async (_instance, state) => {
      await setAlarm(state.storage, 'extract', now + 100_000)
      await setAlarm(state.storage, 'recovery', now + 50_000)
      const both = await state.storage.getAlarm()
      await setAlarm(state.storage, 'recovery', undefined)
      const extractOnly = await state.storage.getAlarm()
      const claims = await claimDueAlarms(state.storage, now + 100_000)
      const retry = await state.storage.getAlarm()
      for (const claim of claims) await acknowledgeAlarm(state.storage, claim)
      return {
        both,
        extractOnly,
        taken: claims.map((claim) => claim.purpose),
        retry,
        after: await state.storage.getAlarm(),
      }
    })

    expect(alarms).toEqual({
      both: now + 50_000,
      extractOnly: now + 100_000,
      taken: ['extract'],
      retry: now + 160_000,
      after: null,
    })
  })
})

describe('durable alarm claims', () => {
  it('preserves concurrent deadlines, rejects stale acknowledgements, and retries after eviction', async () => {
    const stub = env.AGENTS.getByName(uuidv7())
    const now = Date.now() + 100_000
    const old = await runInDurableObject(stub, async (_instance, state) => {
      await setAlarm(state.storage, 'extract', now)
      const [claim] = await claimDueAlarms(state.storage, now)
      if (!claim) throw new Error('Missing claim')
      await setAlarm(state.storage, 'extract', now + 200_000)
      return claim
    })
    await evictDurableObject(stub)
    await runInDurableObject(stub, async (_instance, state) => {
      const [retry] = await claimDueAlarms(state.storage, now + 60_000)
      if (!retry) throw new Error('Missing retry')
      await acknowledgeAlarm(state.storage, old)
      expect(await state.storage.getAlarm()).toBe(now + 120_000)
      await acknowledgeAlarm(state.storage, retry)
      expect(await state.storage.getAlarm()).toBe(now + 200_000)
    })
  })

  it('keeps a failed early purpose retryable without losing later purposes', async () => {
    const stub = env.AGENTS.getByName(uuidv7())
    const now = Date.now() + 100_000
    await runInDurableObject(stub, async (_instance, state) => {
      await setAlarm(state.storage, 'recovery', now)
      await setAlarm(state.storage, 'extract', now)
      const handled: string[] = []
      await dispatchAlarms(state.storage, now, async (purpose) => {
        handled.push(purpose)
        if (purpose === 'recovery') throw new Error('Injected opening failure')
      })
      expect(handled).toEqual(['recovery', 'extract'])
      expect(await state.storage.getAlarm()).toBe(now + 60_000)
      expect((await claimDueAlarms(state.storage, now + 60_000)).map((c) => c.purpose)).toEqual([
        'recovery',
      ])
    })
  })
})

useMockModel()

describe('agent failures, cancellation, and recovery', () => {
  it('reports provider failure as a settled unanswered submission', async () => {
    vi.mocked(globalThis.fetch).mockImplementation(async () =>
      Response.json(
        {
          error: {
            message: 'Invalid API key',
            type: 'invalid_request_error',
            code: 'invalid_api_key',
          },
        },
        { status: 401 },
      ),
    )
    const agentId = await newAgentId()
    await exports.default.sendMessage(agentId, { requestId: 'failed', content: 'Hello' })
    await expect
      .poll(async () => (await exports.default.submission(agentId, 'failed'))?.submission.status)
      .toBe('unanswered')
    const result = await exports.default.submission(agentId, 'failed')
    expect(result?.submission).toMatchObject({
      status: 'unanswered',
      reason: 'model_error',
      detail: expect.stringContaining('Invalid API key'),
    })
    using report = await exports.default.diagnostics(agentId)
    expect(report.submissions).toMatchObject([
      { status: 'unanswered', reason: 'model_error', failureSeqs: [expect.any(Number)] },
    ])
    expect(
      report.events.find((step) => step.seq === report.submissions[0]?.failureSeqs[0]),
    ).toMatchObject({ message: 'chat.model.finished', stopReason: 'error' })
    expect(JSON.stringify(report)).not.toContain('Invalid API key')
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
  })

  it('starts queued input after a run fails, without waiting for new input', async () => {
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    let calls = 0
    vi.mocked(globalThis.fetch).mockImplementation(async () => {
      calls += 1
      if (calls === 1) {
        started.resolve()
        await release.promise
        return Response.json(
          { error: { message: 'Invalid API key', type: 'invalid_request_error' } },
          { status: 401 },
        )
      }
      return modelResponse()
    })
    const agentId = await newAgentId()
    await exports.default.sendMessage(agentId, { requestId: 'failed-first', content: 'First' })
    await exports.default.sendMessage(agentId, { requestId: 'queued-behind', content: 'Second' })
    await started.promise
    release.resolve()
    await expect
      .poll(
        async () => (await exports.default.submission(agentId, 'failed-first'))?.submission.status,
      )
      .toBe('unanswered')
    await expect
      .poll(
        async () => (await exports.default.submission(agentId, 'queued-behind'))?.submission.status,
        {
          timeout: 10_000,
        },
      )
      .toBe('done')
    expect((await exports.default.snapshot(agentId)).snapshot.busy).toBe(false)
  })

  it('places stranded queued input with exactly one model-less placement entry', async () => {
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    let calls = 0
    vi.mocked(globalThis.fetch).mockImplementation(async () => {
      calls += 1
      if (calls === 1) {
        started.resolve()
        await release.promise
        return Response.json(
          { error: { message: 'Invalid API key', type: 'invalid_request_error' } },
          { status: 401 },
        )
      }
      return modelResponse()
    })
    const agentId = await newAgentId()
    const stub = env.AGENTS.getByName(agentId)
    await exports.default.sendMessage(agentId, { requestId: 'place-first', content: 'First' })
    await exports.default.sendMessage(agentId, { requestId: 'place-queued', content: 'Second' })
    await started.promise
    release.resolve()
    await expect
      .poll(
        async () => (await exports.default.submission(agentId, 'place-queued'))?.submission.status,
        { timeout: 10_000 },
      )
      .toBe('done')

    await evictDurableObject(stub)
    const placements = () =>
      runInDurableObject(stub, async (_instance, state) => {
        const storage = await openDurableObjectSqliteStorage(state.storage)
        const harness = await Harness.open(
          storage,
          createAgentOptions(env, [], undefined, await testCredentialStore(agentId)),
          BACKGROUND_CONTEXT,
        )
        try {
          const root = await harness.root(BACKGROUND_CONTEXT)
          const page = await root.entries(
            { order: 'ascending' },
            100,
            undefined,
            BACKGROUND_CONTEXT,
          )
          return page.items.filter((entry) => entry.kind === 'kodama.queue-place')
        } finally {
          await harness.close(BACKGROUND_CONTEXT)
        }
      })

    const placed = await placements()
    expect(placed).toHaveLength(1)
    expect(placed[0]?.model).toBeUndefined()

    await runDurableObjectAlarm(stub)
    expect(await placements()).toHaveLength(1)
  })

  it('keeps the recovery alarm armed when a placement does not start a run', async () => {
    const agentId = await newAgentId()
    const stub = env.AGENTS.getByName(agentId)
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    let calls = 0
    vi.mocked(globalThis.fetch).mockImplementation(async () => {
      calls += 1
      if (calls === 1) {
        started.resolve()
        await release.promise
        return Response.json(
          { error: { message: 'Invalid API key', type: 'invalid_request_error' } },
          { status: 401 },
        )
      }
      return modelResponse()
    })
    await runInDurableObject(stub, async (_instance, state) => {
      const storage = await openDurableObjectSqliteStorage(state.storage)
      const harness = await Harness.open(
        storage,
        createAgentOptions(env, [], undefined, await testCredentialStore(agentId)),
        BACKGROUND_CONTEXT,
      )
      try {
        const root = await harness.root(BACKGROUND_CONTEXT)
        const first = await root.submit(
          { type: 'input', requestId: 'arm-first', content: 'First' },
          BACKGROUND_CONTEXT,
        )
        await root.submit(
          { type: 'input', requestId: 'arm-queued', content: 'Second' },
          BACKGROUND_CONTEXT,
        )
        await started.promise
        const submits: string[] = []
        const fakeConversation: Conversation = Object.create(root)
        fakeConversation.submit = async (draft) => {
          submits.push(draft.type)
          return first
        }
        vi.spyOn(harness, 'conversation').mockImplementation(async () => fakeConversation)
        release.resolve()
        await first.wait(BACKGROUND_CONTEXT)
        const onIdle = vi.fn(async () => undefined)
        await refreshRecovery({
          harness,
          storage: state.storage,
          watching: new Set(),
          onIdle,
          refreshAgain: vi.fn(async () => undefined),
        })
        expect(submits).toEqual(['write'])
        expect(onIdle).not.toHaveBeenCalled()
        expect(await state.storage.getAlarm()).not.toBeNull()
      } finally {
        vi.restoreAllMocks()
        await harness.close(BACKGROUND_CONTEXT)
      }
    })
  })

  it('waits out transient provider failures and retries until an answer arrives', async () => {
    vi.mocked(globalThis.fetch).mockImplementationOnce(async () =>
      Response.json(
        { error: { message: 'The server is overloaded', type: 'server_error' } },
        { status: 503 },
      ),
    )
    const agentId = await newAgentId()
    await exports.default.sendMessage(agentId, { requestId: 'retried', content: 'Hello' })
    await expect
      .poll(async () => (await exports.default.submission(agentId, 'retried'))?.submission.status, {
        timeout: 10_000,
      })
      .toBe('done')
    expect(globalThis.fetch).toHaveBeenCalledTimes(2)
  })

  it('cancels a retrying run and its queued input, then accepts new work', async () => {
    const failed = Promise.withResolvers<void>()
    vi.mocked(globalThis.fetch).mockImplementation(async () => {
      failed.resolve()
      return Response.json({ error: { message: 'Overloaded' } }, { status: 503 })
    })
    const agentId = await newAgentId()
    await exports.default.sendMessage(agentId, { requestId: 'stuck', content: 'First' })
    await exports.default.sendMessage(agentId, { requestId: 'queued', content: 'Second' })
    await failed.promise
    await exports.default.cancel(agentId)
    for (const requestId of ['stuck', 'queued']) {
      expect((await exports.default.submission(agentId, requestId))?.submission.status).toBe(
        'unanswered',
      )
    }
    expect((await exports.default.snapshot(agentId)).snapshot.busy).toBe(false)
    await updateSettings(agentId, { systemPrompt: 'Changed' })
    vi.mocked(globalThis.fetch).mockImplementation(async () => modelResponse())
    await exports.default.sendMessage(agentId, { requestId: 'after', content: 'Third' })
    await waitForAnswer(agentId, 'after')
  })

  it('cancels a generation while the model request is in flight', async () => {
    const started = Promise.withResolvers<void>()
    vi.mocked(globalThis.fetch).mockImplementationOnce(async (_input, init) => {
      started.resolve()
      return new Promise<Response>((_resolve, reject) => {
        const abort = () => reject(new DOMException('Aborted', 'AbortError'))
        if (init?.signal?.aborted) abort()
        else init?.signal?.addEventListener('abort', abort, { once: true })
      })
    })
    const agentId = await newAgentId()
    const text = new Response(
      await exports.default.send(agentId, { requestId: 'inflight', content: 'Hello' }),
    ).text()
    await started.promise
    await exports.default.cancel(agentId)
    const events = decodeEvents(await text)
    expect(events.at(-1)).toMatchObject({
      type: 'submission',
      data: { record: { requestId: 'inflight', status: 'unanswered' } },
    })
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
  })

  it('reports the entry of a cancelled message only when it reached the transcript', async () => {
    const started = Promise.withResolvers<void>()
    vi.mocked(globalThis.fetch).mockImplementationOnce(async (_input, init) => {
      started.resolve()
      return new Promise<Response>((_resolve, reject) => {
        const abort = () => reject(new DOMException('Aborted', 'AbortError'))
        if (init?.signal?.aborted) abort()
        else init?.signal?.addEventListener('abort', abort, { once: true })
      })
    })
    const agentId = await newAgentId()
    await exports.default.sendMessage(agentId, { requestId: 'landed', content: 'First' })
    await started.promise
    await exports.default.sendMessage(agentId, { requestId: 'withdrawn', content: 'Second' })
    await exports.default.cancel(agentId)
    const submission = async (requestId: string) =>
      (await exports.default.submission(agentId, requestId))?.submission
    await expect
      .poll(() => submission('landed'))
      .toMatchObject({
        status: 'unanswered',
        reason: 'aborted',
        entryId: expect.any(Number),
      })
    const withdrawn = await submission('withdrawn')
    expect(withdrawn).toMatchObject({ status: 'unanswered', reason: 'aborted' })
    expect(withdrawn).not.toHaveProperty('entryId')
  })

  it('resumes an interrupted generation from SQLite when an alarm wakes the object', async () => {
    const agentId = await newAgentId()
    const stub = env.AGENTS.getByName(agentId)
    const started = Promise.withResolvers<void>()
    vi.mocked(globalThis.fetch).mockImplementationOnce(async (_input, init) => {
      started.resolve()
      return new Promise<Response>((_resolve, reject) => {
        const abort = () => reject(new DOMException('Interrupted', 'AbortError'))
        if (init?.signal?.aborted) abort()
        else init?.signal?.addEventListener('abort', abort, { once: true })
      })
    })
    await runInDurableObject(stub, async (_instance, state) => {
      const storage = await openDurableObjectSqliteStorage(state.storage)
      const harness = await Harness.open(
        storage,
        createAgentOptions(env, [], undefined, await testCredentialStore(agentId)),
        BACKGROUND_CONTEXT,
      )
      try {
        const root = await harness.root(BACKGROUND_CONTEXT)
        await root.submit(
          { type: 'input', requestId: 'recover', content: 'Finish this' },
          BACKGROUND_CONTEXT,
        )
        await state.storage.setAlarm(Date.now() + 60_000)
        await started.promise
      } finally {
        await harness.close(BACKGROUND_CONTEXT)
      }
    })
    await evictDurableObject(stub)
    await runDurableObjectAlarm(stub)
    await waitForAnswer(agentId, 'recover')
    expect((await exports.default.snapshot(agentId)).snapshot.messages).toEqual([
      expect.objectContaining({ role: 'user', text: 'Finish this' }),
      expect.objectContaining({ role: 'assistant', text: 'Hello from Kodama' }),
    ])
  })
})
