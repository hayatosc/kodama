import { evictDurableObject, runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { reconcileAgents } from '../../control-plane/workflows/reconcile.service.ts'
import { managementDb } from '../../control-plane/db.ts'
import { findAgentById } from '../../control-plane/registry.repository.ts'
import {
  agentService,
  holdStatus,
  management,
  newAgentId,
  desiredSettings,
  updateSettings,
} from '../../testing/management.ts'
import { afterNextMemoryRecordsRead, write } from '../../testing/memory.ts'
import { requestBody, retireModel, textResponse, toolCallResponse } from '../../testing/model.ts'
import { modelResponse, rejectionInObject, waitForAnswer } from '../../testing/rpc.ts'
import * as modelCatalog from '../../control-plane/models.ts'
import { updateAgentVersions } from '../../testing/test-db.repository.ts'
import { insertConfigVersionStatement } from '../../control-plane/versions.repository.ts'
import { currentTimeTool } from '../../tools/current-time.ts'
import { Agent } from '../agent.ts'
import {
  createDeferredCall,
  getDeferredCall,
  invalidateMcpDeferredCalls,
} from '../local-db/deferred.repository.ts'
import { STATUS_KEY } from './restrictions.ts'
import {
  applyOrHold,
  applyPending,
  appliedVersion,
  toolSettings,
  PENDING_CONFIG_KEY,
} from './config-apply.ts'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { readSnapshot } from './agent-events.ts'
import { CONFIG_VERSION_KEY } from './config-apply.ts'
import { withHarness } from '../../testing/harness.ts'

afterEach(() => vi.restoreAllMocks())

async function versions(agentId: string) {
  const row = await findAgentById(management, agentId)
  return { desired: row?.currentVersion, applied: row?.appliedVersion }
}

function reconcile() {
  return reconcileAgents({
    env,
    db: managementDb(env.MANAGEMENT_DB),
    models: modelCatalog.createAgentModels(),
    source: 'system',
    now: Date.now(),
  })
}

async function settled(agentId: string, requestId: string) {
  await expect
    .poll(
      async () => {
        using result = await exports.default.submission(agentId, requestId)
        return result?.submission.status
      },
      { timeout: 10_000 },
    )
    .toMatch(/^(done|unanswered)$/)
  using result = await exports.default.submission(agentId, requestId)
  return result?.submission
}

describe('a version written while a turn runs', () => {
  it('waits for idle, then applies to the next turn without a restart', async () => {
    const agentId = await newAgentId()
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<Response>()
    const bodies: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      bodies.push(requestBody(init))
      if (bodies.length > 1) return modelResponse()
      started.resolve()
      return release.promise
    })
    await exports.default.sendMessage(agentId, { requestId: 'running', content: 'First' })
    await started.promise

    const written = await updateSettings(agentId, {
      model: { provider: 'openai', modelId: 'gpt-6-sol' },
      systemPrompt: 'You are the new prompt.',
    })
    expect(written).toMatchObject({ version: 2, apply: { state: 'pending', appliedVersion: 1 } })
    expect(await agentService().getAgent(agentId)).toMatchObject({
      desiredVersion: 2,
      appliedVersion: 1,
      pending: true,
    })

    release.resolve(modelResponse())
    await waitForAnswer(agentId, 'running')
    expect(bodies[0]).not.toContain('gpt-6-sol')
    expect(bodies[0]).not.toContain('You are the new prompt.')
    await expect.poll(async () => (await versions(agentId)).applied).toBe(2)

    await exports.default.sendMessage(agentId, { requestId: 'next', content: 'Second' })
    await waitForAnswer(agentId, 'next')
    expect(bodies.at(-1)).toContain('gpt-6-sol')
    expect(bodies.at(-1)).toContain('You are the new prompt.')
  })
})

describe('retirement of a held model', () => {
  it('keeps the previous version usable without reporting the held version when the agent becomes idle', async () => {
    const agentId = await newAgentId()
    const original = await desiredSettings(agentId)
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<Response>()
    const bodies: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      bodies.push(requestBody(init))
      if (bodies.length > 1) return modelResponse()
      started.resolve()
      return release.promise
    })
    await exports.default.sendMessage(agentId, { requestId: 'running', content: 'First' })
    await started.promise
    try {
      const written = await updateSettings(agentId, {
        model: { provider: 'xai', modelId: 'grok-4.3' },
        systemPrompt: 'Held prompt.',
      })
      expect(written.apply).toEqual({ state: 'pending', appliedVersion: 1 })
      const create = modelCatalog.createAgentModels
      vi.spyOn(modelCatalog, 'createAgentModels').mockImplementation((credentials) => {
        const models = create(credentials)
        retireModel(models, 'xai', 'grok-4.3')
        return models
      })
    } finally {
      release.resolve(modelResponse())
    }
    await waitForAnswer(agentId, 'running')
    expect(await env.AGENTS.getByName(agentId).getConfig()).toMatchObject({ model: original.model })
    expect(await versions(agentId)).toEqual({ desired: 2, applied: 1 })
    await exports.default.sendMessage(agentId, {
      requestId: 'next',
      content: 'Use the working model.',
    })
    await waitForAnswer(agentId, 'next')
    expect(bodies.at(-1)).toContain(original.model.modelId)
    expect(bodies.at(-1)).not.toContain('Held prompt.')
  })

  it('leaves the held model pending when startup rejects the retired desired version', async () => {
    const agentId = await newAgentId()
    const original = await desiredSettings(agentId)
    const stub = env.AGENTS.getByName(agentId)
    expect(await stub.getConfig()).toMatchObject({ model: original.model })
    const settings = { ...original, model: { ...original.model, modelId: 'retired' } }
    const ceiling = { ...original, toolPolicy: { remember: 'deny' } }
    await insertConfigVersionStatement(management, {
      agentId,
      version: 2,
      settingsJson: JSON.stringify(settings),
      schemaVersion: settings.schemaVersion,
      source: 'operator',
      comment: null,
      createdAt: Date.now(),
    }).run()
    await updateAgentVersions(management, { agentId, currentVersion: 2, appliedVersion: 1 })
    await runInDurableObject(stub, (_, state) =>
      state.storage.put(PENDING_CONFIG_KEY, { agentId, version: 2, settings, ceiling }),
    )
    await evictDurableObject(stub)

    const reopened = env.AGENTS.getByName(agentId)
    expect(await reopened.getConfig()).toMatchObject({ model: original.model })
    expect(
      await runInDurableObject(reopened, async (_, state) => ({
        applied: await appliedVersion(state.storage),
        held: await state.storage.get(PENDING_CONFIG_KEY),
        remember: toolSettings(state.storage)?.toolPolicy?.remember,
      })),
    ).toMatchObject({ applied: 1, held: { version: 2, settings }, remember: 'deny' })
    expect(await versions(agentId)).toEqual({ desired: 2, applied: 1 })
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => modelResponse())
    await exports.default.sendMessage(agentId, { requestId: 'reopened', content: 'Hello' })
    await waitForAnswer(agentId, 'reopened')
  })
})

describe('convergence', () => {
  it('uses only applied shared spaces in the next prompt after configuration fails', async () => {
    const agentId = await newAgentId()
    const sharedSpace = `team-${agentId}`
    const appliedFact = `original-${agentId}`
    const candidateFact = `candidate-${agentId}`
    await write({
      scope: `agent:${agentId}`,
      kind: 'fact',
      content: appliedFact,
      sourceAgentId: agentId,
    })
    await write({
      scope: `shared:${sharedSpace}`,
      kind: 'fact',
      content: candidateFact,
      sourceAgentId: 'memory',
    })
    await updateSettings(agentId, { sharedSpaces: [] })
    const current = await desiredSettings(agentId)
    await runInDurableObject(env.AGENTS.getByName(agentId), async (instance, state) => {
      const transaction = state.storage.transaction.bind(state.storage)
      const fault = vi.spyOn(state.storage, 'transaction').mockImplementationOnce((run) =>
        transaction(async (tx) => {
          vi.spyOn(tx, 'put').mockRejectedValueOnce(new Error('configuration write failed'))
          return run(tx)
        }),
      )
      try {
        expect(
          await instance.applyConfig({
            agentId,
            version: 3,
            settings: { ...current, sharedSpaces: [sharedSpace] },
          }),
        ).toEqual({ state: 'failed', appliedVersion: 2 })
      } finally {
        fault.mockRestore()
      }
    })
    const bodies: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      bodies.push(requestBody(init))
      return modelResponse()
    })
    await exports.default.sendMessage(agentId, { requestId: 'next-prompt', content: 'Hello' })
    await waitForAnswer(agentId, 'next-prompt')
    expect(bodies[0]).toContain(appliedFact)
    expect(bodies[0]).not.toContain(candidateFact)
  })
  it('does not restore removed shared memory when an older refresh finishes last', async () => {
    const agentId = await newAgentId()
    const space = `team-${agentId}`
    const removedFact = `removed-${agentId}`
    await write({
      scope: `shared:${space}`,
      kind: 'fact',
      content: removedFact,
      sourceAgentId: 'memory',
    })
    await updateSettings(agentId, { sharedSpaces: [space] })
    const current = await desiredSettings(agentId)
    await runInDurableObject(env.AGENTS.getByName(agentId), async (instance) => {
      let applied = false
      afterNextMemoryRecordsRead(env.MEMORY_DB, async () => {
        const result = await instance.applyConfig({
          agentId,
          version: 3,
          settings: { ...current, sharedSpaces: [] },
        })
        applied = result.state === 'applied'
      })
      await instance.memoryChanged()
      expect(applied).toBe(true)
    })
    const bodies: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      bodies.push(requestBody(init))
      return modelResponse()
    })
    await exports.default.sendMessage(agentId, { requestId: 'after-removal', content: 'Hello' })
    await waitForAnswer(agentId, 'after-removal')
    expect(bodies).toHaveLength(1)
    expect(bodies[0]).not.toContain(removedFact)
  })
  it('keeps the newer prompt when two refreshes finish out of order at one version', async () => {
    const agentId = await newAgentId()
    const fact = `new-fact-${agentId}`
    await runInDurableObject(env.AGENTS.getByName(agentId), async (instance) => {
      afterNextMemoryRecordsRead(env.MEMORY_DB, async () => {
        await write({
          scope: `agent:${agentId}`,
          kind: 'instruction',
          content: fact,
          sourceAgentId: agentId,
        })
        await instance.memoryChanged()
      })
      await instance.memoryChanged()
    })
    const bodies: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      bodies.push(requestBody(init))
      return modelResponse()
    })
    await exports.default.sendMessage(agentId, { requestId: 'after-refresh', content: 'Hello' })
    await waitForAnswer(agentId, 'after-refresh')
    expect(bodies[0]).toContain(fact)
  })
  it('introduces once when version two supersedes a failed initial push', async () => {
    const agentId = await newAgentId()
    const settings = await desiredSettings(agentId)
    await withHarness(undefined, async (harness, { storage }) => {
      await storage.delete(CONFIG_VERSION_KEY)
      const deps = {
        harness,
        storage,
        change: () => ({}),
        prepareSettings: vi.fn(async () => {}).mockRejectedValueOnce(new Error('offline')),
        report: async () => {},
      }
      const push = (version: number) =>
        applyOrHold(deps, { agentId, version, settings, introductionName: `Agent ${version}` })
      expect((await push(1)).state).toBe('failed')
      expect((await push(2)).state).toBe('applied')
      expect((await push(3)).state).toBe('applied')
      const { entries } = await readSnapshot(harness, BACKGROUND_CONTEXT)
      expect(entries.filter((entry) => entry.kind === 'kodama.introduction')).toMatchObject([
        { data: { name: 'Agent 2' } },
      ])
    })
  })
  it('retries approval invalidation before publishing an applied version', async () => {
    const agentId = await newAgentId()
    const settings = await desiredSettings(agentId)
    await withHarness(undefined, async (harness, { storage }) => {
      const oldVersion = await appliedVersion(storage)
      const version = oldVersion + 1
      const invalidateApprovals = vi
        .fn(async () => {})
        .mockRejectedValueOnce(new Error('unavailable'))
      const report = vi.fn(async () => {})
      const deps = {
        harness,
        storage,
        change: () => ({}),
        prepareSettings: async () => {},
        invalidateApprovals,
        report,
      }
      expect(await applyOrHold(deps, { agentId, version, settings })).toEqual({
        state: 'failed',
        appliedVersion: oldVersion,
      })
      expect(await appliedVersion(storage)).toBe(oldVersion)
      expect(report).not.toHaveBeenCalled()
      expect(await applyPending(deps)).toEqual({ state: 'applied', appliedVersion: version })
      expect(invalidateApprovals).toHaveBeenCalledTimes(2)
      expect(report).toHaveBeenCalledWith(agentId, version)
    })
  })
  it('preserves a pending approval if configuration fails after invalidation', async () => {
    const agentId = await newAgentId()
    const settings = await desiredSettings(agentId)
    await withHarness(undefined, async (harness, { storage }) => {
      const oldVersion = await appliedVersion(storage)
      const version = oldVersion + 1
      const now = Date.now()
      const { approvalId } = createDeferredCall(
        storage,
        {
          toolName: 'mcp_0123456789abcdef0123_0123456789abcdef0123',
          toolDigest: 'old-binding',
          argumentsJson: '{}',
          reason: 'ask',
          sourceTask: 'source',
        },
        now,
      )
      const change = vi
        .fn(() => ({}))
        .mockImplementationOnce(() => {
          throw new Error('configure failed')
        })
      const rollbackRegistry = vi.fn()
      const deps = {
        harness,
        storage,
        change,
        prepareSettings: async () => ({ install: () => {}, rollback: rollbackRegistry }),
        invalidateApprovals: async () => {
          expect(invalidateMcpDeferredCalls(storage, new Map(), now)).toBe(1)
        },
        report: async () => {},
      }
      expect(await applyOrHold(deps, { agentId, version, settings })).toEqual({
        state: 'failed',
        appliedVersion: oldVersion,
      })
      expect(await appliedVersion(storage)).toBe(oldVersion)
      expect(rollbackRegistry).toHaveBeenCalledOnce()
      expect(getDeferredCall(storage, approvalId, now)?.state).toBe('pending')
      expect(await applyPending(deps)).toEqual({ state: 'applied', appliedVersion: version })
      expect(getDeferredCall(storage, approvalId, now)?.state).toBe('expired')
    })
  })
  it('applies a version whose push was lost when the object next opens', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => modelResponse())
    const agentId = await newAgentId()
    await exports.default.snapshot(agentId)
    vi.spyOn(Agent.prototype, 'applyConfig').mockRejectedValueOnce(new Error('push lost'))
    const written = await updateSettings(agentId, { systemPrompt: 'Pulled on open' })
    expect(written.apply.state).toBe('failed')
    expect(await agentService().getAgent(agentId)).toMatchObject({
      desiredVersion: 2,
      appliedVersion: 1,
      pending: true,
    })

    await evictDurableObject(env.AGENTS.getByName(agentId))
    expect((await env.AGENTS.getByName(agentId).getConfig()).systemPrompt).toBe('Pulled on open')
    expect(await versions(agentId)).toEqual({ desired: 2, applied: 2 })
  })

  it('applies a version whose push was lost at the daily reconciliation', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => modelResponse())
    const agentId = await newAgentId()
    await exports.default.snapshot(agentId)
    vi.spyOn(Agent.prototype, 'applyConfig').mockRejectedValueOnce(new Error('push lost'))
    await updateSettings(agentId, { systemPrompt: 'Pushed again' })
    expect(await versions(agentId)).toEqual({ desired: 2, applied: 1 })

    await reconcile()
    expect(await versions(agentId)).toEqual({ desired: 2, applied: 2 })
    expect((await env.AGENTS.getByName(agentId).getConfig()).systemPrompt).toBe('Pushed again')
  })

  it('retains the narrower ceiling through failed applies until a wider version succeeds', async () => {
    const agentId = await newAgentId()
    await updateSettings(agentId, { tools: ['current_time'] })
    const allowed = () =>
      runInDurableObject(
        env.AGENTS.getByName(agentId),
        (_, state) => toolSettings(state.storage)?.tools,
      )
    const prepare = vi.spyOn(env.MEMORY_DB, 'prepare').mockImplementation(() => {
      throw new Error('D1 unavailable')
    })
    try {
      const narrow = await updateSettings(agentId, { tools: [], sharedSpaces: ['team-x'] })
      expect(narrow.apply).toEqual({ state: 'failed', appliedVersion: 2 })
      const wider = await updateSettings(agentId, { tools: ['current_time'] })
      expect(wider.apply).toEqual({ state: 'failed', appliedVersion: 2 })
      expect(await allowed()).toEqual([])
    } finally {
      prepare.mockRestore()
    }
    await evictDurableObject(env.AGENTS.getByName(agentId))
    await env.AGENTS.getByName(agentId).getConfig()
    expect(await versions(agentId)).toEqual({ desired: 4, applied: 4 })
    expect(await allowed()).toEqual(['current_time'])
  })

  it('keeps the previous applied version when one part fails, and retries the version', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => modelResponse())
    const agentId = await newAgentId()
    using before = await env.AGENTS.getByName(agentId).getConfig()
    const prepare = vi.spyOn(env.MEMORY_DB, 'prepare').mockImplementation(() => {
      throw new Error('D1 unavailable')
    })
    const written = await updateSettings(agentId, {
      systemPrompt: 'Needs memory',
      sharedSpaces: ['team-x', 'global'],
    })
    expect(written.apply).toEqual({ state: 'failed', appliedVersion: 1 })
    expect(await versions(agentId)).toEqual({ desired: 2, applied: 1 })
    expect(await env.AGENTS.getByName(agentId).getConfig()).toEqual(before)

    prepare.mockRestore()
    await reconcile()
    expect(await versions(agentId)).toEqual({ desired: 2, applied: 2 })
    expect(await env.AGENTS.getByName(agentId).getConfig()).toMatchObject({
      systemPrompt: 'Needs memory',
      sharedSpaces: ['team-x', 'global'],
    })
  })
})

describe('ordering', () => {
  it('ignores a push older than the applied version and refuses a malformed version', async () => {
    const agentId = await newAgentId()
    const first = await desiredSettings(agentId)
    await updateSettings(agentId, { systemPrompt: 'Version two' })
    const stub = env.AGENTS.getByName(agentId)

    expect(await stub.applyConfig({ agentId, version: 1, settings: first })).toEqual({
      state: 'stale',
      appliedVersion: 2,
    })
    for (const version of [0, 1.5, Number.NaN, -3]) {
      expect(
        await rejectionInObject(stub, (agent) =>
          agent.applyConfig({ agentId, version, settings: first }),
        ),
      ).toMatch(/version must be a positive integer/)
    }
    expect((await stub.getConfig()).systemPrompt).toBe('Version two')
    expect(await versions(agentId)).toEqual({ desired: 2, applied: 2 })
  })
})

describe('restrictions', () => {
  it('admits no new owner or peer input after a stop, but replays an existing receipt', async () => {
    const id = await newAgentId()
    const senderAgentId = await newAgentId()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => modelResponse())
    const input = { requestId: 'original', content: 'Hello' }
    const accepted = await env.AGENTS.getByName(id).sendMessage(input)
    await waitForAnswer(id, input.requestId)
    await runInDurableObject(env.AGENTS.getByName(id), (_, state) =>
      state.storage.kv.put(STATUS_KEY, 'paused'),
    )
    expect(await env.AGENTS.getByName(id).sendMessage(input)).toBe(accepted)
    for (const origin of [undefined, { senderAgentId, hop: 1 }]) {
      const requestId = origin ? 'late-peer' : 'late-owner'
      expect(
        await rejectionInObject(env.AGENTS.getByName(id), (agent) =>
          agent.sendMessage({ requestId, content: 'Too late' }, origin),
        ),
      ).toMatch(/agent_restricted/)
      expect(await env.AGENTS.getByName(id).submission(requestId)).toBeUndefined()
    }
  })
  it('stop the next external call in the running turn, without waiting for idle', async () => {
    const agentId = await newAgentId()
    await updateSettings(agentId, { tools: ['current_time'] })
    const execute = vi.spyOn(currentTimeTool, 'execute')
    const stub = () => env.AGENTS.getByName(agentId)
    const started = Promise.withResolvers<void>()
    const response = Promise.withResolvers<Response>()
    let requests = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      requests++
      if (requests > 1) return textResponse('Should not be reached')
      started.resolve()
      return response.promise
    })
    await exports.default.sendMessage(agentId, { requestId: 'restricted', content: 'Time?' })
    await started.promise
    await runInDurableObject(stub(), (_, state) => state.storage.kv.put(STATUS_KEY, 'paused'))
    response.resolve(toolCallResponse({ name: 'current_time', arguments: {} }))
    const submission = await settled(agentId, 'restricted')
    expect(submission).toMatchObject({ status: 'unanswered', reason: 'model_error' })
    expect(submission?.status === 'unanswered' ? submission.detail : '').toMatch(/agent_restricted/)
    expect(requests).toBe(1)
    expect(execute).not.toHaveBeenCalled()

    const other = await newAgentId()
    const sent = await rejectionInObject(stub(), (agent) =>
      agent.sendTo(other, { requestId: 'm', content: 'Hello' }),
    )
    expect(sent).toMatch(/agent_restricted/)

    await holdStatus(agentId, 'active')
    vi.mocked(globalThis.fetch).mockImplementation(async () => modelResponse())
    await exports.default.sendMessage(agentId, { requestId: 'again', content: 'Hello' })
    await waitForAnswer(agentId, 'again')
  })
})
