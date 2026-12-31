import {
  createExecutionContext,
  createScheduledController,
  runInDurableObject,
} from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vite-plus/test'
import { openLocalDb } from './agent/local-db/local.ts'
import { storedMemoryCopy } from './agent/local-db/memory.repository.ts'
import { DAILY_MAINTENANCE_CRON } from './contracts.ts'
import { defaultAgentSettings } from './control-plane/config.ts'
import { findAgentById } from './control-plane/registry.repository.ts'
import {
  claimSubscriptionLogin,
  findSubscriptionLogin,
  keepSubscriptionCredential,
} from './credentials/subscription-login.repository.ts'
import { insertConfigVersionStatement } from './control-plane/versions.repository.ts'
import AgentService, * as entrypoint from './index.ts'
import { runBatch } from './lib/reylo.ts'
import { uuidv7 } from './lib/uuid.ts'
import { consolidationDay } from './memory/consolidation.service.ts'
import type { MemoryJob } from './memory/jobs.ts'
import { jobId, MEMORY_AGENT_ID } from './memory/jobs.ts'
import { management, newAgentId, seedOnce } from './testing/management.ts'
import { context, db, memoryAgent, write } from './testing/memory.ts'
import { searchMemory } from './memory/store/search.service.ts'
import { recordLedger } from './memory/store/statements.repository.ts'
import { writeTaskProgress } from './memory/store/tasks.service.ts'
import { applyOperation } from './memory/store/records.service.ts'
import type { NewRecord } from './memory/store/records.service.ts'
import { agentScope } from './memory/store/db.ts'
import { requestBody, textResponse, toolCallResponse, toolResults } from './testing/model.ts'
import { updateAgentVersionsStatement } from './testing/test-db.repository.ts'

beforeAll(seedOnce)

afterEach(() => vi.restoreAllMocks())

function runCron(now: number): Promise<void> {
  const service = new AgentService(createExecutionContext(), { ...env, CLI_TOKEN: '' })
  return service.scheduled(
    createScheduledController({ scheduledTime: now, cron: DAILY_MAINTENANCE_CRON }),
  )
}

async function agentWithLostVersion(systemPrompt: string): Promise<string> {
  const agentId = await newAgentId(undefined, false)
  await runBatch(management, [
    insertConfigVersionStatement(management, {
      agentId,
      version: 1,
      settingsJson: JSON.stringify({ ...defaultAgentSettings(env), systemPrompt }),
      schemaVersion: 1,
      source: 'system',
      comment: null,
      createdAt: Date.now(),
    }),
    updateAgentVersionsStatement(management, {
      agentId,
      currentVersion: 1,
      appliedVersion: 0,
    }),
  ])
  return agentId
}

describe('AgentService', () => {
  it('only exposes recent task summaries belonging to the requested readable agent', async () => {
    const agentId = await newAgentId()
    const other = await newAgentId()
    const task = {
      slug: 'weekly-review',
      title: '週報の作成',
      status: 'blocked' as const,
      summary: '売上データを確認中',
    }
    await writeTaskProgress(db, context(1000), { ...task, agentId, body: 'Internal notes' })
    await writeTaskProgress(db, context(2000), {
      ...task,
      agentId: other,
      body: 'Other notes',
      title: 'Other',
    })
    await writeTaskProgress(db, context(3000), {
      ...task,
      agentId,
      slug: 'earlier',
      status: 'completed',
      body: 'History',
    })
    expect(await exports.default.taskProgress(agentId)).toEqual([
      { ...task, updatedAt: 1000 },
      { ...task, slug: 'earlier', status: 'completed', updatedAt: 3000 },
    ])
    await expect(Promise.resolve(exports.default.taskProgress(uuidv7()))).rejects.toThrow(TypeError)
  })

  it('rejects invalid workspace ids on workspace file RPCs', async () => {
    const service = new AgentService(createExecutionContext(), { ...env, CLI_TOKEN: '' })
    const requestId = uuidv7()
    const calls: Array<() => Promise<unknown>> = [
      () => service.listWorkspaceFiles('invalid-workspace'),
      () => service.workspaceFile('invalid-workspace', 'file'),
      () =>
        service.uploadWorkspaceFile('invalid-workspace', {
          requestId,
          filename: 'note.txt',
          mediaType: 'text/plain',
          bytes: new Uint8Array([97]),
        }),
      () => service.downloadWorkspaceFile('invalid-workspace', 'file'),
      () =>
        service.deleteWorkspaceFile('invalid-workspace', {
          requestId,
          fileId: 'file',
        }),
      () =>
        service.importWorkspaceDmArtifact('invalid-workspace', {
          requestId,
          agentId: uuidv7(),
          artifactId: 'artifact',
        }),
      () => service.listWorkspaceWorkFiles('invalid-workspace', 'work'),
    ]
    for (const call of calls) {
      await expect(call()).rejects.toThrow('workspaceId must be a lowercase UUID v7')
    }
  })

  it('reports committed curator changes by Japan day without exposing memory contents', async () => {
    const at = Date.parse('2026-01-01T15:00:00Z')
    const change = (action: string, now: number, actor = 'memory-agent') =>
      recordLedger(db, { ...context(now), actor }, action, 'private-id', { content: 'private' })
    await runBatch(db, [
      change('write', at - 1),
      change('write', at),
      change('invalidate', at),
      change('conflict', at),
      change('write', at, 'operator'),
      change('task_archived', at, 'consolidation'),
    ])
    expect(await exports.default.memoryReports()).toEqual([
      {
        day: '2026-01-01',
        added: 1,
        updated: 0,
        invalidated: 0,
        reprioritized: 0,
        skills: 0,
        tasks: 0,
      },
      {
        day: '2026-01-02',
        added: 1,
        updated: 0,
        invalidated: 1,
        reprioritized: 0,
        skills: 0,
        tasks: 1,
      },
    ])
  })

  it('does not expose credential rotation or KEK maintenance RPCs', () => {
    const service = new AgentService(createExecutionContext(), { ...env, CLI_TOKEN: '' })
    expect('rotateCredential' in service).toBe(false)
    expect('rewrapCredentials' in service).toBe(false)
  })

  it('settles an awaited rejected RPC and remains callable', async () => {
    await expect(
      Promise.resolve(
        exports.default.sendMessage('', {
          requestId: '',
          content: 'Hello',
        }),
      ),
    ).rejects.toThrow()
    const response = await exports.default.fetch('https://kodama.test/')
    expect(response.status).toBe(404)
    await response.body?.cancel()
  })

  it('exports only the RPC entrypoint, Durable Object and deployment workflow', () => {
    expect(Object.keys(entrypoint).sort()).toEqual(['Agent', 'SettingsMigration', 'default'])
    for (const method of [
      'seed',
      'createAgent',
      'listAgents',
      'getAgent',
      'resolveAgent',
      'renameAgent',
      'getConfig',
      'updateConfig',
      'rollbackConfig',
      'configHistory',
      'sendMessage',
      'sendAttachedMessage',
      'notifications',
      'readNotification',
      'snapshot',
      'uploadArtifact',
      'listArtifacts',
      'downloadArtifact',
      'previewOffice',
      'deleteArtifact',
      'usage',
      'audit',
      'scheduled',
    ]) {
      expect(AgentService.prototype).toHaveProperty(method, expect.any(Function))
    }
  })

  it('answers HTTP with 404, since agents are reached only through RPC', async () => {
    const response = await exports.default.fetch('https://kodama.test/')

    expect(response.status).toBe(404)
  })

  it('ignores late deliveries from the retired ten-minute trigger without touching D1', async () => {
    const prepare = vi.spyOn(env.MANAGEMENT_DB, 'prepare')
    const service = new AgentService(createExecutionContext(), { ...env, CLI_TOKEN: '' })
    await service.scheduled(
      createScheduledController({ scheduledTime: Date.now(), cron: '*/10 * * * *' }),
    )
    expect(prepare).not.toHaveBeenCalled()
  })

  it('leaves legacy settings untouched on daily maintenance and config reads', async () => {
    const { version } = await exports.default.getConfig(MEMORY_AGENT_ID)
    await management
      .prepare(
        "UPDATE agent_config_versions SET settings_json = json_remove(settings_json, '$.preset') WHERE agent_id = ? AND version = ?",
      )
      .bind(MEMORY_AGENT_ID, version)
      .run()
    await runCron(Date.now())
    expect((await findAgentById(management, MEMORY_AGENT_ID))?.currentVersion).toBe(version)
    const legacy = await exports.default.getConfig(MEMORY_AGENT_ID)
    expect(legacy.version).toBe(version)
    expect(legacy.settings.preset).toBeUndefined()
  })

  it('pushes a lost version and queues consolidation of a changed scope on the daily cron', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) =>
      toolResults(requestBody(init)) === 0
        ? toolCallResponse({ name: 'memory_decline', arguments: { reason: 'Nothing to merge' } })
        : textResponse('Declined.'),
    )
    const agentId = await agentWithLostVersion('Pushed by the cron')
    const owner = uuidv7()
    await write({
      scope: `agent:${owner}`,
      kind: 'fact',
      content: 'Uses pnpm',
      sourceAgentId: owner,
    })
    const now = Date.now() + 1

    await runCron(now)

    const row = await findAgentById(management, agentId)
    expect(row).toMatchObject({ currentVersion: 1, appliedVersion: 1 })
    expect((await env.AGENTS.getByName(agentId).getConfig()).systemPrompt).toBe(
      'Pushed by the cron',
    )
    const job: MemoryJob = {
      kind: 'consolidate',
      scope: `agent:${owner}`,
      day: consolidationDay(now),
    }
    expect(await memoryAgent().jobStatus(await jobId(job))).toMatchObject({ kind: 'consolidate' })
  }, 30_000)

  it('still queues consolidation when reconciliation fails', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => textResponse('Done.'))
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(env.MANAGEMENT_DB, 'prepare').mockImplementation(() => {
      throw new Error('management database is down')
    })
    const owner = uuidv7()
    await write({
      scope: `agent:${owner}`,
      kind: 'fact',
      content: 'Uses pnpm',
      sourceAgentId: owner,
    })
    const now = Date.now() + 1

    await runCron(now)

    expect(errors).toHaveBeenCalledWith('Configuration reconciliation failed', 'Error')
    const job: MemoryJob = {
      kind: 'consolidate',
      scope: `agent:${owner}`,
      day: consolidationDay(now),
    }
    expect(await memoryAgent().jobStatus(await jobId(job))).toMatchObject({ kind: 'consolidate' })
  }, 30_000)

  it('forgets the tokens of an expired login no finish came back for', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => textResponse('Done.'))
    const now = Date.now()
    const requestId = `login-${crypto.randomUUID()}`
    const claimId = crypto.randomUUID()
    await claimSubscriptionLogin(management, {
      requestId,
      claimId,
      claimedAt: now - 2 * 60 * 60_000,
      staleBefore: 0,
      keepUntil: now - 60_000,
    })
    await keepSubscriptionCredential(management, { requestId, claimId, sealedCredential: 'sealed' })

    await runCron(now)

    expect(await findSubscriptionLogin(management, requestId)).toBeUndefined()
  })
})

describe('memories', () => {
  it("pages an agent's own active memories newest first, optionally of one kind", async () => {
    const agentId = await newAgentId()
    const other = await newAgentId()
    const scope = agentScope(agentId)
    const at = (now: number, record: Omit<NewRecord, 'origin' | 'observedAt'>) =>
      applyOperation(db, context(now), {
        type: 'write',
        record: { origin: 'remember', observedAt: now, ...record },
      }).then((result) => (result.status === 'applied' ? result.recordId : ''))
    const fact = await at(1000, {
      scope,
      kind: 'fact',
      content: '発表は 11/7',
      sourceAgentId: agentId,
    })
    const rule = await at(2000, {
      scope,
      kind: 'instruction',
      content: '要約は 3 行以内',
      sourceAgentId: agentId,
    })
    await write({
      scope: agentScope(other),
      kind: 'fact',
      content: '別の記憶',
      sourceAgentId: other,
    })

    const first = await exports.default.memories(agentId, { limit: 1 })
    expect(first.memories).toEqual([
      expect.objectContaining({
        memoryId: rule,
        kind: 'instruction',
        content: '要約は 3 行以内',
        origin: 'remember',
        sourceAgentId: agentId,
        pinned: false,
      }),
    ])
    expect(first.nextBefore).toBe(rule)
    const second = await exports.default.memories(agentId, { limit: 1, before: first.nextBefore })
    expect(second).toEqual({ memories: [expect.objectContaining({ memoryId: fact })] })
    expect(
      (await exports.default.memories(agentId, { kind: 'fact' })).memories.map((m) => m.memoryId),
    ).toEqual([fact])
  })

  it('includes configured shared spaces newest-first and still rejects foreign cursors', async () => {
    const agentId = await newAgentId()
    const scope = agentScope(agentId)
    const at = (now: number, record: Omit<NewRecord, 'origin' | 'observedAt'>) =>
      applyOperation(db, context(now), {
        type: 'write',
        record: { origin: 'remember', observedAt: now, ...record },
      }).then((result) => (result.status === 'applied' ? result.recordId : ''))
    const own = await at(1000, {
      scope,
      kind: 'fact',
      content: '自分の記憶',
      sourceAgentId: agentId,
    })
    const sharedResult = await applyOperation(db, context(2000), {
      type: 'write',
      record: {
        scope: 'shared:global',
        kind: 'fact',
        content: '共有の記憶',
        origin: 'shared',
        observedAt: 2000,
        sourceAgentId: 'memory',
      },
    })
    expect(sharedResult.status).toBe('applied')
    const sharedId = sharedResult.status === 'applied' ? sharedResult.recordId : ''
    const otherShared = await at(3000, {
      scope: 'shared:other',
      kind: 'fact',
      content: '別の共有',
      sourceAgentId: 'memory',
    })

    const page = await exports.default.memories(agentId, {})
    expect(page.memories.map((m) => m.memoryId)).toEqual([sharedId, own])
    expect(page.memories[0]).toMatchObject({ origin: 'shared', content: '共有の記憶' })

    const older = await exports.default.memories(agentId, { before: sharedId })
    expect(older.memories.map((m) => m.memoryId)).toEqual([own])

    await expect(
      Promise.resolve(exports.default.memories(agentId, { before: otherShared })),
    ).rejects.toThrow(TypeError)
  })

  it('corrects a memory in place, once per version, and finds it by its new words', async () => {
    const agentId = await newAgentId()
    const scope = agentScope(agentId)
    const memoryId = await write({
      scope,
      kind: 'fact',
      content: '発表は大阪',
      sourceAgentId: agentId,
    })
    const revise = (content: string, expected: string, id = memoryId) =>
      exports.default.reviseMemory(agentId, { memoryId: id, content, expected })
    const contents = async () =>
      (await exports.default.memories(agentId)).memories
        .filter((memory) => memory.memoryId === memoryId)
        .map((memory) => memory.content)
    const found = async (query: string) =>
      (await searchMemory(db, { scopes: [scope], query, now: Date.now(), limit: 5 })).map(
        (row) => row.id,
      )
    expect(await revise('発表は札幌', '発表は大阪')).toBe(true)
    expect(await contents()).toEqual(['発表は札幌'])
    expect(await found('札幌')).toEqual([memoryId])
    expect(await found('大阪')).toEqual([])
    await expect(Promise.resolve(revise('発表は福岡', '発表は大阪'))).rejects.toThrow(
      'version_conflict',
    )
    expect(await revise('発表は大阪', '発表は札幌')).toBe(true)
    expect(await contents()).toEqual(['発表は大阪'])
    const other = await newAgentId()
    const foreign = await write({
      scope: agentScope(other),
      kind: 'fact',
      content: '別の記憶',
      sourceAgentId: other,
    })
    expect(await revise('書き換え', '別の記憶', foreign)).toBe(false)
  })

  it('forgets a memory the agent can read and leaves the others', async () => {
    const agentId = await newAgentId()
    const other = await newAgentId()
    const record = { kind: 'fact' } as const
    const own = await write({
      ...record,
      scope: agentScope(agentId),
      content: '間違った記憶',
      sourceAgentId: agentId,
    })
    const kept = await write({
      ...record,
      scope: agentScope(agentId),
      content: '正しい記憶',
      sourceAgentId: agentId,
    })
    const shared = await write({
      ...record,
      scope: 'shared:global',
      content: '間違った共有',
      sourceAgentId: 'memory',
    })
    const foreign = await write({
      ...record,
      scope: agentScope(other),
      content: '別のエージェントの記憶',
      sourceAgentId: other,
    })
    const agent = env.AGENTS.getByName(agentId)
    const prompt = () =>
      runInDurableObject(
        agent,
        async (_instance, state) => storedMemoryCopy(await openLocalDb(state.storage))?.text,
      )
    await agent.memoryChanged()
    expect(await prompt()).toContain('間違った記憶')
    expect(await exports.default.forgetMemory(agentId, own)).toBe(true)
    expect(await prompt()).not.toContain('間違った記憶')
    expect(await prompt()).toContain('正しい記憶')
    expect(await exports.default.forgetMemory(agentId, own)).toBe(true)
    expect(await exports.default.forgetMemory(agentId, shared)).toBe(true)
    expect(await exports.default.forgetMemory(agentId, foreign)).toBe(false)
    expect(await exports.default.forgetMemory(agentId, 'missing')).toBe(false)
    const ids = async (id: string) =>
      (await exports.default.memories(id)).memories.map((memory) => memory.memoryId)
    const left = await ids(agentId)
    expect(left).toContain(kept)
    expect(left).not.toContain(own)
    expect(left).not.toContain(shared)
    expect(await ids(other)).toContain(foreign)
  })

  it('rejects an unknown agent and an invalid page', async () => {
    const agentId = await newAgentId()
    await expect(Promise.resolve(exports.default.memories(uuidv7()))).rejects.toThrow(TypeError)
    const other = await newAgentId()
    const foreign = await write({
      scope: agentScope(other),
      kind: 'fact',
      content: '別のエージェントの記憶',
      sourceAgentId: other,
    })
    for (const query of [
      { limit: 0 },
      { limit: 101 },
      { before: '' },
      { before: 'missing' },
      { before: foreign },
    ])
      await expect(Promise.resolve(exports.default.memories(agentId, query))).rejects.toThrow(
        TypeError,
      )
  })
})

describe('catalog', () => {
  it('lists the registered optional tools and the models of providers with a credential', async () => {
    const catalog = await exports.default.catalog()
    expect(catalog.providerNames?.['openai']).toBe('OpenAI')
    expect(catalog.tools.map((tool) => tool.name)).toEqual(
      expect.arrayContaining(['web_search', 'web_fetch', 'contact_agent', 'schedule_task']),
    )
    expect(catalog.tools.every((tool) => tool.description.length > 0)).toBe(true)
    expect(catalog.models).toContainEqual(
      expect.objectContaining({
        provider: env.DEFAULT_MODEL_PROVIDER,
        modelId: env.DEFAULT_MODEL_ID,
      }),
    )
    expect(catalog.models).toContainEqual({
      provider: 'openai',
      modelId: 'gpt-6.3-astra',
      name: 'GPT-6.3 Astra',
    })
    expect(catalog.models.some((model) => model.provider === 'google')).toBe(false)
  })
})
