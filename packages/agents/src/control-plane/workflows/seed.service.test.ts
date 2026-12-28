import { runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vite-plus/test'
import { Agent } from '../../agent/agent.ts'
import { APPLIED_SETTINGS_KEY } from '../../agent/runtime/config-apply.ts'
import { isRecord } from '../../lib/record.ts'
import { runBatch } from '../../lib/reylo.ts'
import { uuidv7 } from '../../lib/uuid.ts'
import { MEMORY_AGENT_ID } from '../../memory/jobs.ts'
import { revokeCredential } from '../../credentials/management.service.ts'
import { credentialCall, registerTestCredentials } from '../../testing/credentials.ts'
import { agentService, management, seedOnce } from '../../testing/management.ts'
import { activeContents, memoryAgent } from '../../testing/memory.ts'
import {
  requestBody,
  retireModel,
  textResponse,
  toolCallResponse,
  toolResults,
} from '../../testing/model.ts'
import { useMockModel, waitForAnswer } from '../../testing/rpc.ts'
import {
  listAllAgents,
  listAllAuditLog,
  listAllConfigVersions,
  listAllSystemSettings,
  listPiEntryRecords,
} from '../../testing/test-db.repository.ts'
import { mainAgentState, resolveMainAgent, setMainAgent } from '../main-agent.repository.ts'
import { findAgentById } from '../registry.repository.ts'
import { FIRST_AGENT_PROMPT, reconcileMemoryPreset, seed, seedProviders } from './seed.service.ts'

beforeAll(seedOnce)

useMockModel()
afterEach(() => vi.restoreAllMocks())

async function firstAgent() {
  const id = await resolveMainAgent(management, Date.now())
  const row = id ? await findAgentById(management, id) : undefined
  if (row === undefined) throw new Error('The seed created no first agent')
  return row
}

async function clearSeedRows() {
  const tables = [
    'audit_log',
    'main_agent',
    'credential_grants',
    'agent_config_versions',
    'agents',
    'system_settings',
  ]
  await runBatch(
    management,
    tables.map((table) => management.prepare(`DELETE FROM ${table}`)),
  )
}

describe('seedProviders', () => {
  it("names the memory and first agents' providers once each", () => {
    const split = { ...env, MEMORY_MODEL_PROVIDER: 'xai', MEMORY_MODEL_ID: 'grok-4.3' }
    expect(seedProviders(split).toSorted()).toEqual(['openai', 'xai'].toSorted())
    expect(seedProviders({ ...split, MEMORY_MODEL_PROVIDER: env.DEFAULT_MODEL_PROVIDER })).toEqual([
      env.DEFAULT_MODEL_PROVIDER,
    ])
  })
})

describe('seed', () => {
  it.each(['openai', 'xai', 'all'])(
    'starts from a configured provider when %s is missing',
    async (missing) => {
      await clearSeedRows()
      const call = credentialCall()
      const ids = await registerTestCredentials()
      for (const provider of missing === 'all' ? ['openai', 'xai'] : [missing]) {
        const credentialId = ids[provider]
        if (!credentialId) throw new Error(`Missing ${provider} test credential`)
        await revokeCredential(call, credentialId)
      }
      const identity = await listAllSystemSettings(management)
      const seeded = seed({
        ...call,
        env: { ...env, MEMORY_MODEL_PROVIDER: 'xai', MEMORY_MODEL_ID: 'grok-4.3' },
      })
      if (missing === 'all') {
        await expect(seeded).rejects.toThrow('credential_unavailable')
        expect(await listAllAgents(management)).toEqual([])
        expect(await listAllSystemSettings(management)).toEqual(identity)
      } else {
        await seeded
        const providers = new Set(
          (await listAllConfigVersions(management)).map((version) => {
            const parsed: unknown = JSON.parse(version.settingsJson)
            if (
              !isRecord(parsed) ||
              !isRecord(parsed.model) ||
              typeof parsed.model.provider !== 'string'
            )
              throw new Error('Unreadable seed settings')
            return parsed.model.provider
          }),
        )
        expect(providers).toEqual(new Set([missing === 'openai' ? 'xai' : 'openai']))
      }
      await clearSeedRows()
      await runBatch(management, [management.prepare('DELETE FROM credentials')])
      await registerTestCredentials()
      await exports.default.seed()
    },
  )

  it.each(['memory', 'first'])(
    'validates the %s default before any fresh seed writes',
    async (agent) => {
      await clearSeedRows()
      const defaults = { ...env, MEMORY_MODEL_PROVIDER: 'xai', MEMORY_MODEL_ID: 'grok-4.3' }
      const call = credentialCall()
      if (agent === 'memory')
        retireModel(call.models, defaults.MEMORY_MODEL_PROVIDER, defaults.MEMORY_MODEL_ID)
      else retireModel(call.models, env.DEFAULT_MODEL_PROVIDER, env.DEFAULT_MODEL_ID)
      await expect(seed({ ...call, env: defaults })).rejects.toThrow('Unknown model')
      expect(await listAllAgents(management)).toEqual([])
      expect(await listAllConfigVersions(management)).toEqual([])
      expect(await listAllAuditLog(management)).toEqual([])
      expect(await listAllSystemSettings(management)).toEqual([])
      await exports.default.seed()
    },
  )

  it('registers the memory agent on its existing object, and the first agent like any other', async () => {
    await runInDurableObject(memoryAgent(), async (_instance, state) => {
      await state.storage.put('test:marker', 'kept')
    })

    const seeded = await agentService().seed()
    const again = await agentService().seed()
    expect(again).toEqual(seeded)
    expect(seeded.memoryAgentId).toBe(MEMORY_AGENT_ID)

    const memory = await findAgentById(management, MEMORY_AGENT_ID)
    expect(memory).toMatchObject({
      kind: 'dedicated',
      objectName: 'kodama:memory',
      status: 'active',
      currentVersion: 1,
      appliedVersion: 1,
    })
    const marker = await runInDurableObject(memoryAgent(), (_instance, state) =>
      state.storage.get('test:marker'),
    )
    expect(marker).toBe('kept')

    const first = await firstAgent()
    expect(first).toMatchObject({
      kind: 'working',
      displayName: 'Kodama',
      status: 'active',
      currentVersion: 1,
      appliedVersion: 1,
    })
    expect(first.objectName).toBe(first.agentId)
    expect(first).not.toHaveProperty('ownerId')
    const settings = await listAllSystemSettings(management)
    expect(Object.fromEntries(settings.map((row) => [row.key, JSON.parse(row.valueJson)]))).toEqual(
      { install_id: seeded.installId },
    )
    expect((await listAllAgents(management)).filter((row) => row.kind === 'working').length).toBe(1)

    const { settings: v1 } = await agentService().getConfig(first.agentId)
    expect(v1.systemPrompt).toBe(FIRST_AGENT_PROMPT)
    await exports.default.sendMessage(first.agentId, { requestId: 'hi', content: 'Hello' })
    await waitForAnswer(first.agentId, 'hi')
  })

  it('keeps later changes to the first agent when it runs again', async () => {
    await agentService().seed()
    const { agentId } = await firstAgent()
    const { settings } = await agentService().getConfig(agentId)
    const desired = (await agentService().getAgent(agentId)).desiredVersion
    await agentService().updateConfig(agentId, {
      requestId: uuidv7(),
      settings: { ...settings, systemPrompt: 'Changed later' },
      expectedVersion: desired,
    })
    await agentService().renameAgent(agentId, { displayName: 'Renamed' })
    await agentService().seed()
    expect((await firstAgent()).agentId).toBe(agentId)
    const after = await agentService().getAgent(agentId)
    expect(after).toMatchObject({ displayName: 'Renamed', desiredVersion: desired + 1 })
    expect((await agentService().getConfig(agentId)).settings.systemPrompt).toBe('Changed later')
  })

  it('creates no other first agent when the main agent was deleted', async () => {
    await agentService().seed()
    const previous = await firstAgent()
    const other = await agentService().createAgent({ requestId: uuidv7(), displayName: 'Next' })
    expect((await firstAgent()).agentId).toBe(previous.agentId)
    await agentService().deleteAgent(previous.agentId)
    await Promise.all([agentService().seed(), agentService().seed()])
    expect(
      (await listAllAgents(management))
        .filter((row) => row.kind === 'working' && row.status === 'active')
        .map((row) => row.agentId),
    ).toEqual([other.agentId])
    const { generation } = await mainAgentState(management, Date.now())
    await setMainAgent(
      management,
      { agentId: other.agentId, expectedGeneration: generation },
      Date.now(),
    )
    await agentService().seed()
    expect((await firstAgent()).agentId).toBe(other.agentId)
  })

  it('lets the memory agent take its model from its versions', async () => {
    await agentService().seed()
    const current = await agentService().getConfig(MEMORY_AGENT_ID)
    const result = await agentService().updateConfig(MEMORY_AGENT_ID, {
      requestId: uuidv7(),
      settings: { ...current.settings, model: { provider: 'xai', modelId: 'grok-4.3' } },
      expectedVersion: current.version,
    })
    expect(result.apply.appliedVersion).toBe(current.version + 1)
    expect((await memoryAgent().getConfig()).model).toEqual({
      provider: 'xai',
      modelId: 'grok-4.3',
    })
    expect(env.MEMORY_MODEL_PROVIDER).toBe('')
  })

  it.each(['ask', 'auto'] as const)('rejects a new %s memory agent tool policy', async (policy) => {
    const current = await agentService().getConfig(MEMORY_AGENT_ID)
    await expect(
      async () =>
        await agentService().updateConfig(MEMORY_AGENT_ID, {
          requestId: uuidv7(),
          settings: { ...current.settings, toolPolicy: { memory_write: policy } },
          expectedVersion: current.version,
        }),
    ).rejects.toThrow('allow or deny')
    expect((await agentService().getConfig(MEMORY_AGENT_ID)).version).toBe(current.version)
  })

  it.each(['deny', 'ask', 'auto'] as const)(
    'blocks a stored %s tool policy in memory jobs',
    async (policy) => {
      await agentService().seed()
      const current = await agentService().getConfig(MEMORY_AGENT_ID)
      const result = await agentService().updateConfig(MEMORY_AGENT_ID, {
        requestId: uuidv7(),
        settings: { ...current.settings, toolPolicy: { memory_write: 'deny' } },
        expectedVersion: current.version,
      })
      expect(result.apply.appliedVersion).toBe(current.version + 1)

      if (policy !== 'deny') {
        await runInDurableObject(memoryAgent(), (_instance, state) =>
          state.storage.put(APPLIED_SETTINGS_KEY, {
            ...current.settings,
            toolPolicy: { memory_write: policy },
          }),
        )
      }
      const sourceAgentId = uuidv7()
      const fact = `Denied fact ${sourceAgentId.slice(0, 8)}`
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) =>
        toolResults(requestBody(init)) === 0
          ? toolCallResponse({ name: 'memory_write', arguments: { kind: 'fact', content: fact } })
          : textResponse('Could not write.'),
      )
      const job = await memoryAgent().enqueue({
        kind: 'remember',
        sourceAgentId,
        content: fact,
        sourceEntries: { from: 1, to: 1 },
      })
      await expect
        .poll(async () => (await memoryAgent().jobStatus(job.jobId))?.status, { timeout: 10_000 })
        .toBe('settled')
      expect(await activeContents(sourceAgentId)).toEqual([])
      const blocked = await runInDurableObject(memoryAgent(), (_instance, state) =>
        listPiEntryRecords(state.storage.sql),
      )
      expect(JSON.stringify(blocked)).toContain("denied by the agent's tool policy")
    },
  )

  it('replays creation and synchronizes the memory agent after retirement of both defaults', async () => {
    const seeded = await agentService().seed()
    const call = credentialCall()
    const model = { provider: 'xai', modelId: 'grok-4.3' }
    const first = await firstAgent()
    for (const agentId of [first.agentId, MEMORY_AGENT_ID]) {
      const current = await agentService().getConfig(agentId)
      if (agentId === MEMORY_AGENT_ID) {
        vi.spyOn(Agent.prototype, 'applyConfig').mockRejectedValueOnce(new Error('push lost'))
      }
      const next = await agentService().updateConfig(agentId, {
        requestId: uuidv7(),
        expectedVersion: current.version,
        settings: { ...current.settings, model },
      })
      if (agentId === MEMORY_AGENT_ID) expect(next.apply.state).toBe('failed')
      else
        expect(next.apply).toEqual({
          state: expect.stringMatching(/^(?:applied|stale)$/),
          appliedVersion: next.version,
        })
    }
    const versions = await listAllConfigVersions(management)
    retireModel(call.models, env.DEFAULT_MODEL_PROVIDER, env.DEFAULT_MODEL_ID)
    expect(await seed(call)).toEqual(seeded)
    expect(await listAllConfigVersions(management)).toEqual(versions)
    const memory = await agentService().getAgent(MEMORY_AGENT_ID)
    expect(memory.appliedVersion).toBe(memory.desiredVersion)
    expect((await memoryAgent().getConfig()).model).toEqual(model)
    expect((await firstAgent()).agentId).toBe(first.agentId)
  })

  it('backfills preset metadata and legacy display name for pre-existing memory agents while preserving operator edits', async () => {
    await agentService().seed()
    const current = await agentService().getConfig(MEMORY_AGENT_ID)
    const { preset: _dropped, ...legacySettings } = current.settings

    // Case 1: untouched pre-PR memory agent ('Memory agent', no preset)
    await runBatch(management, [
      management
        .prepare("UPDATE agents SET display_name = 'Memory agent' WHERE agent_id = ?")
        .bind(MEMORY_AGENT_ID),
      management
        .prepare(
          'UPDATE agent_config_versions SET settings_json = ? WHERE agent_id = ? AND version = ?',
        )
        .bind(JSON.stringify(legacySettings), MEMORY_AGENT_ID, current.version),
      management
        .prepare('DELETE FROM audit_log WHERE op_id = ?')
        .bind(`agent.config:${MEMORY_AGENT_ID}:seed:memory-agent-preset`),
    ])

    await agentService().seed()
    const backfilledConfig = await agentService().getConfig(MEMORY_AGENT_ID)
    const backfilledAgent = await agentService().getAgent(MEMORY_AGENT_ID)
    expect(backfilledAgent.displayName).toBe('メモ鳥')
    expect(backfilledConfig.settings.preset).toEqual({ id: 'memory-agent', version: 1 })
    expect(backfilledAgent.appliedVersion).toBe(backfilledAgent.desiredVersion)

    // Re-running seed after backfill is a no-op
    const versionsAfterBackfill = await listAllConfigVersions(management)
    await agentService().seed()
    expect(await listAllConfigVersions(management)).toEqual(versionsAfterBackfill)

    // Case 2: operator-customized pre-PR memory agent (custom name & model, no preset)
    const customModel = { provider: 'xai', modelId: 'grok-4.3' }
    const latest = await agentService().getConfig(MEMORY_AGENT_ID)
    const { preset: _droppedAgain, ...customLegacySettings } = {
      ...latest.settings,
      model: customModel,
    }
    await runBatch(management, [
      management
        .prepare("UPDATE agents SET display_name = 'Custom Memory' WHERE agent_id = ?")
        .bind(MEMORY_AGENT_ID),
      management
        .prepare(
          'UPDATE agent_config_versions SET settings_json = ? WHERE agent_id = ? AND version = ?',
        )
        .bind(JSON.stringify(customLegacySettings), MEMORY_AGENT_ID, latest.version),
      management
        .prepare('DELETE FROM audit_log WHERE op_id = ?')
        .bind(`agent.config:${MEMORY_AGENT_ID}:seed:memory-agent-preset`),
    ])

    await reconcileMemoryPreset(credentialCall(), 'Memory agent', {
      ...latest,
      settings: customLegacySettings,
    })
    const preservedAgent = await agentService().getAgent(MEMORY_AGENT_ID)
    const preservedConfig = await agentService().getConfig(MEMORY_AGENT_ID)
    expect(preservedAgent.displayName).toBe('Custom Memory')
    expect(preservedConfig.settings.model).toEqual(customModel)
    expect(preservedConfig.settings.preset).toEqual({ id: 'memory-agent', version: 1 })
  })
})
