import { env, exports } from 'cloudflare:workers'
import { createModels } from '@earendil-works/pi-ai'
import { beforeAll, describe, expect, it, vi } from 'vite-plus/test'
import { uuidv7 } from '../../lib/uuid.ts'
import { MEMORY_AGENT_ID } from '../../memory/jobs.ts'
import { agentScope } from '../../memory/store/db.ts'
import { listActiveRecordContents } from '../../memory/store/records.repository.ts'
import { agentService, caller, management, newAgentId, seedOnce } from '../../testing/management.ts'
import { db, write } from '../../testing/memory.ts'
import { readEvents, useMockModel, waitForAnswer } from '../../testing/rpc.ts'
import {
  listAllAgents,
  listAllAuditLog,
  listAllConfigVersions,
  listAuditByTarget,
  updateConfigVersionModelId,
} from '../../testing/test-db.repository.ts'
import { runBatch } from '../../lib/reylo.ts'
import * as audit from '../audit.service.ts'
import { createAgentModels } from '../models.ts'
import { writeVersionStatements, reportApplied } from '../versions.service.ts'
import {
  createAgent as createFromWorkflow,
  updateConfig,
  rollbackConfig,
} from './agents.service.ts'
import { defaultAgentSettings } from '../config.ts'
import { findAgentById } from '../registry.repository.ts'
import { listConfigVersionRows } from '../versions.repository.ts'

beforeAll(seedOnce)

useMockModel()

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

function rejection(promise: Promise<unknown>): Promise<string> {
  return Promise.resolve(promise).then(
    () => 'accepted',
    (error: unknown) => String(error),
  )
}

async function create(displayName = 'Researcher', slug?: string) {
  return agentService().createAgent({
    requestId: uuidv7(),
    displayName,
    settings: defaultAgentSettings(env),
    ...(slug === undefined ? {} : { slug }),
  })
}

const uniqueSlug = () => `agent-${uuidv7().slice(-12)}`

it('rejects an invalid default before reserving the request ID or slug', async () => {
  const call = {
    db: management,
    env,
    source: 'operator' as const,
    models: createAgentModels(),
    now: Date.now(),
  }
  const request = { requestId: uuidv7(), displayName: 'Default model', slug: uniqueSlug() }
  const invalid = { ...call, models: createModels() }
  await expect(createFromWorkflow(invalid, request)).rejects.toThrow('Unknown model')
  expect(await audit.auditByOpId(management, `agent.create:${request.requestId}`)).toBeUndefined()
  expect(await createFromWorkflow(call, request)).toMatchObject({
    slug: request.slug,
    status: 'active',
  })
})

it('counts an agent in its provider credential coverage by the current version', async () => {
  await caller()
  const created = await create()
  const configuration = await agentService().getConfig(created.agentId)
  const openai = (await exports.default.listCredentials()).find(
    (row) => row.provider === 'openai' && row.status === 'active',
  )
  if (!openai) throw new Error('Missing openai test credential')
  const covered = async () =>
    (await exports.default.credentialCoverage(openai.credentialId)).agents.includes(created.agentId)
  expect(await covered()).toBe(true)
  await agentService().updateConfig(created.agentId, {
    requestId: uuidv7(),
    expectedVersion: 1,
    settings: { ...configuration.settings, model: { provider: 'xai', modelId: 'grok-4.3' } },
  })
  expect(await covered()).toBe(false)
  await agentService().rollbackConfig(created.agentId, {
    requestId: uuidv7(),
    expectedVersion: 2,
    toVersion: 1,
  })
  expect(await covered()).toBe(true)
})

it('includes an agent still running the old provider until the new version is applied', async () => {
  const created = await create()
  const before = await agentService().getConfig(created.agentId)
  const credential = (await exports.default.listCredentials()).find(
    (c) => c.provider === before.settings.model.provider && c.status === 'active',
  )
  if (!credential) throw new Error('Missing active provider')
  const covered = async () =>
    (await exports.default.credentialCoverage(credential.credentialId)).agents.filter(
      (id) => id === created.agentId,
    )
  await runBatch(
    management,
    writeVersionStatements(
      management,
      { source: 'operator', now: Date.now(), opId: uuidv7() },
      created.agentId,
      1,
      { ...before.settings, model: { provider: 'xai', modelId: 'grok-4.3' } },
      {},
    ),
  )
  expect(await covered()).toEqual([created.agentId])
  await reportApplied(management, created.agentId, 2)
  expect(await covered()).toEqual([])
})

it('rejects a provider revoked between preparation and the creation batch', async () => {
  const credential = await exports.default.putCredential({
    requestId: uuidv7(),
    provider: 'anthropic',
    secret: 'sk-test-revoked-at-commit',
  })
  const db = new Proxy(management, {
    get(target, key) {
      if (key === 'batch')
        return async (statements: D1PreparedStatement[]) => {
          await exports.default.revokeCredential(credential.credentialId)
          return target.batch(statements)
        }
      const value: unknown = Reflect.get(target, key)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  const requestId = uuidv7()
  const before = await listAllAgents(management)
  await expect(
    createFromWorkflow(
      { db, env, models: createAgentModels(), source: 'operator', now: Date.now() },
      {
        requestId,
        displayName: 'Race',
        settings: {
          ...defaultAgentSettings(env),
          model: { provider: 'anthropic', modelId: 'claude-haiku-4-5' },
        },
      },
    ),
  ).rejects.toThrow('credential_unavailable')
  expect(await listAllAgents(management)).toEqual(before)
  expect(await audit.auditByOpId(management, `agent.create:${requestId}`)).toBeUndefined()
})

it('refuses a chat-originated create if deletion won before the write', async () => {
  const creator = await newAgentId()
  await agentService().deleteAgent(creator)
  const requestId = uuidv7()
  const before = await listAllAgents(management)
  await expect(
    createFromWorkflow(
      { db: management, env, models: createAgentModels(), source: 'operator', now: Date.now() },
      { requestId, displayName: 'Child' },
      false,
      creator,
    ),
  ).rejects.toThrow('agent_restricted')
  expect(await listAllAgents(management)).toEqual(before)
  expect(await audit.auditByOpId(management, `agent.create:${requestId}`)).toBeUndefined()
})

it('reads retired models in detail and history for recovery but never writes them', async () => {
  await caller()
  const { agentId } = await create()
  const retired = 'model-the-catalog-dropped'
  await updateConfigVersionModelId(management, { agentId, version: 1, modelId: retired })
  const [detail, history] = await Promise.all([
    agentService().getConfig(agentId),
    agentService().configHistory(agentId),
  ])
  expect(detail.settings.model.modelId).toBe(retired)
  expect(history).toEqual([detail])
  const write = (modelId: string) =>
    agentService().updateConfig(agentId, {
      requestId: uuidv7(),
      expectedVersion: detail.version,
      settings: { ...detail.settings, model: { ...detail.settings.model, modelId } },
    })
  expect(await rejection(write(retired))).toContain('Unknown model')
  const replacement = defaultAgentSettings(env).model.modelId
  expect((await write(replacement)).version).toBe(2)
  expect(
    await rejection(
      agentService().rollbackConfig(agentId, {
        requestId: uuidv7(),
        expectedVersion: 2,
        toVersion: 1,
      }),
    ),
  ).toContain('Unknown model')
  expect((await agentService().getConfig(agentId)).settings.model.modelId).toBe(replacement)
  expect(
    (await agentService().configHistory(agentId)).map((v) => v.settings.model.modelId),
  ).toEqual([replacement, retired])
})

it('rejects a provider without a credential before create or version writes', async () => {
  await caller()
  const source = await create()
  const configuration = await agentService().getConfig(source.agentId)
  const settings = {
    ...configuration.settings,
    model: { provider: 'anthropic', modelId: 'claude-haiku-4-5' },
  }
  const state = async () => ({
    agents: await listAllAgents(management),
    versions: await listAllConfigVersions(management),
    audit: await listAllAuditLog(management),
  })
  const before = await state()
  expect(
    await rejection(
      agentService().createAgent({ requestId: uuidv7(), displayName: 'No credential', settings }),
    ),
  ).toContain('credential_unavailable')
  expect(await state()).toEqual(before)
  expect(
    await rejection(
      agentService().updateConfig(source.agentId, {
        requestId: uuidv7(),
        expectedVersion: 1,
        settings,
      }),
    ),
  ).toContain('credential_unavailable')
  expect(await state()).toEqual(before)
  const anthropic = await exports.default.putCredential({
    requestId: uuidv7(),
    provider: 'anthropic',
    secret: 'sk-ant-revoked-later-1234',
  })
  await agentService().updateConfig(source.agentId, {
    requestId: uuidv7(),
    expectedVersion: 1,
    settings,
  })
  await agentService().updateConfig(source.agentId, {
    requestId: uuidv7(),
    expectedVersion: 2,
    settings: configuration.settings,
  })
  await exports.default.revokeCredential(anthropic.credentialId)
  const historical = await state()
  expect(
    await rejection(
      agentService().rollbackConfig(source.agentId, {
        requestId: uuidv7(),
        expectedVersion: 3,
        toVersion: 2,
      }),
    ),
  ).toContain('credential_unavailable')
  expect(await state()).toEqual(historical)
})

describe('createAgent', () => {
  it('assigns a UUID v7, writes the registry, version 1, and audit without user ownership, and activates it', async () => {
    await caller()
    const created = await create('Researcher', uniqueSlug())
    expect(created.agentId).toMatch(UUID_V7)
    const registry = await findAgentById(management, created.agentId)
    expect(registry).toMatchObject({
      objectName: created.agentId,
      kind: 'working',
      currentVersion: 1,
      appliedVersion: 1,
    })
    expect(created).toMatchObject({
      kind: 'working',
      status: 'active',
      desiredVersion: 1,
      appliedVersion: 1,
      pending: false,
    })
    const versions = await listConfigVersionRows(management, created.agentId, { limit: 50 })
    expect(versions.map((row) => row.version)).toEqual([1])
    expect(registry).not.toHaveProperty('ownerId')
    expect(versions[0]?.source).toBe('operator')
    const audit = await listAuditByTarget(management, { targetId: created.agentId })
    expect(audit.map((row) => row.action)).toEqual(['agent.create', 'agent.activate'])

    await exports.default.sendMessage(created.agentId, { requestId: 'hi', content: 'Hello' })
    await waitForAnswer(created.agentId, 'hi')
  })

  it('returns the first agent for a repeated requestId, and refuses a taken slug', async () => {
    await caller()
    const request = {
      requestId: uuidv7(),
      displayName: 'Once',
      slug: uniqueSlug(),
      settings: defaultAgentSettings(env),
    }
    const first = await agentService().createAgent(request)
    const again = await agentService().createAgent(request)
    expect(again.agentId).toBe(first.agentId)
    const taken = agentService().createAgent({
      ...request,
      requestId: uuidv7(),
    })
    expect(await rejection(taken)).toMatch(/slug is taken/)
  })

  it('creates one agent for two concurrent deliveries of the same request', async () => {
    await caller()
    const request = {
      requestId: uuidv7(),
      displayName: 'Twice',
      slug: uniqueSlug(),
      settings: defaultAgentSettings(env),
    }

    const [first, second] = await Promise.all([
      agentService().createAgent(request),
      agentService().createAgent(request),
    ])

    expect(second.agentId).toBe(first.agentId)
    const stream = readEvents(await exports.default.subscribe(first.agentId))
    try {
      const snapshot = await stream.next()
      expect(snapshot.data).toMatchObject({
        entries: expect.arrayContaining([
          expect.objectContaining({
            kind: 'kodama.introduction',
            data: expect.objectContaining({ name: 'Twice' }),
          }),
        ]),
      })
      expect(JSON.stringify(snapshot.data).match(/kodama\.introduction/g)).toHaveLength(1)
    } finally {
      await stream.cancel()
    }
    const rows = (await listAllAgents(management)).filter((row) => row.slug === request.slug)
    expect(rows).toHaveLength(1)
  })

  it('rejects obsolete credential selection before creating an agent', async () => {
    await caller()
    const request = {
      requestId: uuidv7(),
      displayName: 'Obsolete selection',
      slug: uniqueSlug(),
      settings: defaultAgentSettings(env),
      credentials: { credentialId: uuidv7() },
    }
    expect(await rejection(agentService().createAgent(request))).toMatch(
      /requestId and displayName/,
    )
    expect((await listAllAgents(management)).some((row) => row.slug === request.slug)).toBe(false)
    expect(await audit.auditByOpId(management, `agent.create:${request.requestId}`)).toBeUndefined()
  })

  it('never accepts an ID from the caller', async () => {
    await caller()
    const request = {
      requestId: uuidv7(),
      displayName: 'Chosen',
      agentId: uuidv7(),
    }
    const withId = agentService().createAgent(request)
    expect(await rejection(withId)).toMatch(/requestId and displayName/)
  })
})

describe('renameAgent', () => {
  it('changes only the display name and slug: the UUID, object, memory, and history stay', async () => {
    await caller()
    const created = await create('Before', uniqueSlug())
    const { agentId } = created
    await exports.default.sendMessage(agentId, { requestId: 'before', content: 'Hello' })
    await waitForAnswer(agentId, 'before')
    await write({
      scope: agentScope(agentId),
      kind: 'fact',
      content: 'Likes tea',
      sourceAgentId: agentId,
    })
    const slug = uniqueSlug()

    const renamed = await agentService().renameAgent(agentId, {
      displayName: 'After',
      slug,
    })
    expect(renamed).toMatchObject({ agentId, displayName: 'After', slug, desiredVersion: 1 })
    expect((await agentService().resolveAgent(slug)).agentId).toBe(agentId)
    const history = (await exports.default.snapshot(agentId)).snapshot.messages
    expect(history.filter((message) => message.role === 'user')).toHaveLength(1)
    const memory = await listActiveRecordContents(db, agentScope(agentId))
    expect(memory).toEqual(['Likes tea'])
    const cleared = await agentService().renameAgent(agentId, { slug: null })
    expect(cleared.slug).toBeUndefined()
  })

  it('refuses a slug another agent has and keeps the old one', async () => {
    await caller()
    const taken = uniqueSlug()
    await create('Holder', taken)
    const slug = uniqueSlug()
    const { agentId } = await create('Mover', slug)

    const refused = agentService().renameAgent(agentId, { slug: taken })

    expect(await rejection(refused)).toMatch(`slug is taken: ${taken}`)
    expect((await agentService().getAgent(agentId)).slug).toBe(slug)
  })
})

describe('setAgentAvatar', () => {
  it('keeps the chosen parts until they are cleared, without a new config version', async () => {
    await caller()
    const created = await agentService().createAgent({
      requestId: uuidv7(),
      displayName: 'Dressed',
      avatar: { accessory: 'beret' },
    })
    const { agentId } = created
    expect(created.avatar).toEqual({ accessory: 'beret' })

    const changed = await agentService().setAgentAvatar(agentId, {
      color: 'sky',
      accessory: 'mortarboard',
    })
    expect(changed).toMatchObject({
      avatar: { color: 'sky', accessory: 'mortarboard' },
      desiredVersion: created.desiredVersion,
    })
    expect(changed.updatedAt).toBeGreaterThan(created.updatedAt)
    const listed = (await agentService().listAgents()).find((agent) => agent.agentId === agentId)
    expect(listed?.avatar).toEqual(changed.avatar)

    expect((await agentService().setAgentAvatar(agentId, null)).avatar).toBeUndefined()
  })

  it('refuses an unknown accessory', async () => {
    await caller()
    const { agentId } = await create('Plain')
    const refused = exports.default.setAgentAvatar(agentId, JSON.parse('{"accessory":"crown"}'))
    expect(await rejection(refused)).toMatch(/Invalid type/)
    expect((await agentService().getAgent(agentId)).avatar).toBeUndefined()
  })
})

describe('listAgents and resolveAgent', () => {
  it('lists registry rows with desired and applied versions, and the memory agent as dedicated', async () => {
    await caller()
    const created = await create()
    const listed = await agentService().listAgents()
    expect(listed.find((row) => row.agentId === created.agentId)).toMatchObject({
      desiredVersion: 1,
      appliedVersion: 1,
      pending: false,
    })
    expect(listed.find((row) => row.agentId === MEMORY_AGENT_ID)).toMatchObject({
      kind: 'dedicated',
      desiredVersion: 1,
    })
    const dedicated = await agentService().listAgents({ kind: 'dedicated' })
    expect(dedicated.map((row) => row.agentId)).toEqual([MEMORY_AGENT_ID])
    expect((await agentService().resolveAgent(created.agentId.slice(0, 30))).agentId).toBe(
      created.agentId,
    )
  })
})

describe('configuration versions', () => {
  it('lets exactly one of two updates from the same version win, and leaves nothing of the other', async () => {
    await caller()
    const { agentId } = await create()
    const { settings } = await agentService().getConfig(agentId)
    const update = (systemPrompt: string) =>
      Promise.resolve(
        agentService().updateConfig(agentId, {
          requestId: uuidv7(),
          settings: { ...settings, systemPrompt },
          expectedVersion: 1,
        }),
      ).then(
        (result) => ({ ok: true as const, version: result.version }),
        (error: unknown) => ({ ok: false as const, error: String(error) }),
      )
    const results = await Promise.all([update('First'), update('Second')])
    const won = results.filter((result) => result.ok)
    const lost = results.filter((result) => !result.ok)
    expect(won).toEqual([{ ok: true, version: 2 }])
    expect(lost).toHaveLength(1)
    expect(lost[0]).toMatchObject({ error: expect.stringMatching(/version_conflict/) })

    const versions = await listConfigVersionRows(management, agentId, { limit: 50 })
    expect(versions.map((row) => row.version).reverse()).toEqual([1, 2])
    const configAudits = await listAuditByTarget(management, { targetId: agentId })
    expect(configAudits.filter((row) => row.action === 'agent.config')).toHaveLength(1)
    const row = await findAgentById(management, agentId)
    expect(row?.currentVersion).toBe(2)
  })

  it('treats a resent update as the first one', async () => {
    await caller()
    const { agentId } = await create()
    const { settings } = await agentService().getConfig(agentId)
    const request = {
      requestId: uuidv7(),
      settings: { ...settings, systemPrompt: 'Once' },
      expectedVersion: 1,
    }
    expect((await agentService().updateConfig(agentId, request)).version).toBe(2)
    expect((await agentService().updateConfig(agentId, request)).version).toBe(2)
    expect((await agentService().getAgent(agentId)).desiredVersion).toBe(2)
  })

  it('returns the committed version when an identical edit lands after the receipt lookup misses', async () => {
    const { agentId } = await create()
    const { settings } = await agentService().getConfig(agentId)
    const request = { requestId: uuidv7(), expectedVersion: 1, settings }
    const lookup = audit.auditByOpId
    using spy = vi.spyOn(audit, 'auditByOpId').mockImplementationOnce(async (db, opId) => {
      const receipt = await lookup(db, opId)
      expect(receipt).toBeUndefined()
      expect((await agentService().updateConfig(agentId, request)).version).toBe(2)
      return receipt
    })
    expect((await agentService().updateConfig(agentId, request)).version).toBe(2)
    expect(spy).toHaveBeenCalled()
    expect((await agentService().configHistory(agentId)).map((row) => row.version)).toEqual([2, 1])
    const entries = await listAuditByTarget(management, { targetId: agentId })
    expect(entries.filter((entry) => entry.action === 'agent.config')).toHaveLength(1)
  })

  it('returns superseded receipts without pushing them and retries a still-desired missed push', async () => {
    const { agentId } = await create()
    const { settings } = await agentService().getConfig(agentId)
    const call = {
      db: management,
      env,
      models: createAgentModels(),
      source: 'operator' as const,
      now: Date.now(),
    }
    const enable = {
      requestId: uuidv7(),
      expectedVersion: 1,
      settings: { ...settings, tools: settings.tools.filter((name) => name !== 'current_time') },
    }
    const rollback = { requestId: uuidv7(), expectedVersion: 2, toVersion: 1 }
    {
      using missed = vi.spyOn(env.AGENTS, 'getByName').mockImplementation(() => {
        throw new Error('Object unavailable')
      })
      expect(await updateConfig(call, agentId, enable)).toMatchObject({
        version: 2,
        apply: { state: 'failed', appliedVersion: 1 },
      })
      expect(await rollbackConfig(call, agentId, rollback)).toMatchObject({
        version: 3,
        apply: { state: 'failed', appliedVersion: 1 },
      })
      expect(missed).toHaveBeenCalledTimes(2)
    }
    using delivery = vi.spyOn(env.AGENTS, 'getByName')
    expect(await updateConfig(call, agentId, enable)).toEqual({
      version: 2,
      apply: { state: 'stale', appliedVersion: 1 },
    })
    expect(delivery).not.toHaveBeenCalled()
    expect(await rollbackConfig(call, agentId, rollback)).toEqual({
      version: 3,
      apply: { state: 'applied', appliedVersion: 3 },
    })
    expect(await findAgentById(management, agentId)).toMatchObject({
      currentVersion: 3,
      appliedVersion: 3,
    })
  })

  it('replays exact historical edits after model retirement but never commits a new retired selection', async () => {
    const { agentId } = await create()
    const { settings } = await agentService().getConfig(agentId)
    const request = { requestId: uuidv7(), expectedVersion: 1, settings, comment: 'Original' }
    const rollback = { requestId: uuidv7(), expectedVersion: 2, toVersion: 1 }
    expect((await agentService().updateConfig(agentId, request)).version).toBe(2)
    expect((await agentService().rollbackConfig(agentId, rollback)).version).toBe(3)
    const retired = {
      db: management,
      env,
      models: createModels(),
      source: 'operator' as const,
      now: Date.now(),
    }
    expect((await updateConfig(retired, agentId, request)).version).toBe(2)
    expect((await rollbackConfig(retired, agentId, rollback)).version).toBe(3)
    for (const change of [
      { settings: { ...settings, description: 'Changed' } },
      { comment: 'Changed' },
    ])
      await expect(updateConfig(retired, agentId, { ...request, ...change })).rejects.toThrow(
        'different configuration edit',
      )
    await expect(
      updateConfig(retired, agentId, { ...request, requestId: uuidv7(), expectedVersion: 3 }),
    ).rejects.toThrow('Unknown model')
    await expect(
      rollbackConfig(retired, agentId, { ...rollback, requestId: uuidv7(), expectedVersion: 3 }),
    ).rejects.toThrow('Unknown model')
    expect((await agentService().configHistory(agentId)).map((row) => row.version)).toEqual([
      3, 2, 1,
    ])
  })

  it('does not accept a changed payload as a replay of a configuration edit', async () => {
    const { agentId } = await create()
    const { settings } = await agentService().getConfig(agentId)
    const request = { requestId: uuidv7(), expectedVersion: 1, settings, comment: 'First' }
    await agentService().updateConfig(agentId, request)
    for (const change of [
      { comment: 'Other' },
      { settings: { ...settings, systemPrompt: 'Other' } },
    ])
      await expect(
        Promise.resolve(agentService().updateConfig(agentId, { ...request, ...change })),
      ).rejects.toThrow('different configuration edit')
    await expect(
      Promise.resolve(
        agentService().rollbackConfig(agentId, {
          requestId: request.requestId,
          expectedVersion: 1,
          toVersion: 1,
          comment: request.comment,
        }),
      ),
    ).rejects.toThrow('different configuration edit')
    expect((await agentService().getConfig(agentId)).version).toBe(2)
  })

  it.each(['update', 'rollback'] as const)(
    'rejects a %s replay whose expected version differs from the recorded write',
    async (kind) => {
      await caller()
      const { agentId } = await create()
      const { settings } = await agentService().getConfig(agentId)
      const requestId = uuidv7()
      const send = (expectedVersion: number) =>
        kind === 'update'
          ? agentService().updateConfig(agentId, { requestId, expectedVersion, settings })
          : agentService().rollbackConfig(agentId, {
              requestId,
              expectedVersion,
              toVersion: 1,
            })
      expect((await send(1)).version).toBe(2)
      for (const expected of [0, 2]) {
        await expect(Promise.resolve(send(expected))).rejects.toThrow('version_conflict:')
      }
      expect((await send(1)).version).toBe(2)
      expect((await agentService().configHistory(agentId)).map((row) => row.version)).toEqual([
        2, 1,
      ])
      expect(await agentService().getAgent(agentId)).toMatchObject({
        desiredVersion: 2,
        appliedVersion: 2,
      })
    },
  )

  it('answers two concurrent deliveries of one update with the same version', async () => {
    await caller()
    const { agentId } = await create()
    const { settings } = await agentService().getConfig(agentId)
    const request = {
      requestId: uuidv7(),
      settings: { ...settings, systemPrompt: 'Concurrent' },
      expectedVersion: 1,
    }

    const results = await Promise.all([
      agentService().updateConfig(agentId, request),
      agentService().updateConfig(agentId, request),
    ])

    expect(results.map((result) => result.version)).toEqual([2, 2])
    expect((await agentService().getAgent(agentId)).desiredVersion).toBe(2)
  })

  it('refuses to read the configuration of an agent with no version', async () => {
    const agentId = await newAgentId(undefined, false)

    const refused = agentService().getConfig(agentId)

    expect(await rejection(refused)).toMatch(`Agent ${agentId} has no configuration version`)
  })

  it('rolls back by writing the old content as a new version, and lists who changed what and when', async () => {
    await caller()
    const { agentId } = await create()
    const v1 = await agentService().getConfig(agentId)
    await agentService().updateConfig(agentId, {
      requestId: uuidv7(),
      settings: { ...v1.settings, systemPrompt: 'Changed' },
      expectedVersion: 1,
      comment: 'try a new prompt',
    })
    const rolled = await agentService().rollbackConfig(agentId, {
      requestId: uuidv7(),
      toVersion: 1,
      expectedVersion: 2,
    })
    expect(rolled.version).toBe(3)
    expect((await agentService().getConfig(agentId)).settings).toEqual(v1.settings)
    expect((await env.AGENTS.getByName(agentId).getConfig()).systemPrompt).toBe(
      v1.settings.systemPrompt,
    )
    const history = await agentService().configHistory(agentId)
    expect(history.map(({ version, source, comment }) => ({ version, source, comment }))).toEqual([
      { version: 3, source: 'operator', comment: 'rollback to version 1' },
      { version: 2, source: 'operator', comment: 'try a new prompt' },
      { version: 1, source: 'operator', comment: 'create' },
    ])
    for (const entry of history) expect(entry.createdAt).toBeGreaterThan(0)
    expect(
      (await agentService().configHistory(agentId, { before: 3, limit: 1 })).map((e) => e.version),
    ).toEqual([2])
  })
})

describe('the seed in this file', () => {
  it('is in place before the other tests act', async () => {
    expect((await seedOnce()).memoryAgentId).toBe(MEMORY_AGENT_ID)
  })
})
