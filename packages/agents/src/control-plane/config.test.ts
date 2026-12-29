import { evictDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { describe, expect, it, vi } from 'vite-plus/test'
import { uuidv7 } from '../lib/uuid.ts'
import { desiredSettings, management, newAgentId, updateSettings } from '../testing/management.ts'
import { rejectionInObject, useMockModel, waitForAnswer } from '../testing/rpc.ts'
import { parseInput } from '../validation.ts'
import { agentSettingsSchema, defaultAgentSettings, parseSettings } from './config.ts'
import { createAgentModels } from './models.ts'
import { listConfigVersionRows } from './versions.repository.ts'
import { updateConfig } from './workflows/agents.service.ts'

const schema = agentSettingsSchema(createAgentModels())
const valid = defaultAgentSettings({
  DEFAULT_MODEL_PROVIDER: 'openai',
  DEFAULT_MODEL_ID: 'gpt-6-luna',
})
const credentialId = uuidv7()

describe('agent settings schema', () => {
  it.each(['labels', 'sharedSpaces'] as const)(
    'preserves ordinary hyphenated %s identifiers',
    (field) => {
      const input = { ...valid, [field]: ['xai-research'] }
      expect(() => parseInput(schema, input)).not.toThrow()
      expect(parseSettings(createAgentModels(), input)[field]).toEqual(['xai-research'])
    },
  )

  it('keeps unknown credential-shaped free text stable across settings reloads', () => {
    const models = createAgentModels()
    const settings = parseSettings(models, { ...valid, systemPrompt: 'Keep sk-private123456 safe' })
    expect(settings.systemPrompt).toBe('Keep sk-private123456 safe')
    expect(parseSettings(models, settings)).toEqual(settings)
  })

  it('accepts complete settings with every optional field in its one shape', () => {
    const settings = {
      ...valid,
      thinkingLevel: 'high',
      tools: ['current_time'],
      description: 'Research assistant',
      labels: ['research', 'team-a'],
      memoryPolicy: { extract: false, remember: true },
      toolPolicy: {
        current_time: 'allow',
        remember: 'deny',
        web_search: 'ask',
        web_fetch: 'auto',
      },
      sharedSpaces: Array.from({ length: 8 }, (_, index) => `space-${index}`),
    }
    expect(parseInput(schema, settings)).toEqual(settings)
  })

  it('rejects unknown fields, other shapes, models, and tools as client errors', () => {
    for (const [invalid, message] of [
      [{ ...valid, apiKey: 'secret' }, 'schemaVersion'],
      [{ ...valid, schemaVersion: 2 }, 'schemaVersion must be 1'],
      [{ ...valid, thinkingLevel: 'extreme' }, 'thinkingLevel'],
      [{ ...valid, model: { provider: 'openai', modelId: 'missing' } }, 'Unknown model'],
      [{ ...valid, tools: ['unknown_tool'] }, 'Unknown tool or duplicate MCP selection'],
      [{ ...valid, tools: ['current_time', 'current_time'] }, 'unique'],
      [{ ...valid, memoryPolicy: { extract: true } }, 'memoryPolicy'],
      [{ ...valid, budget: { dailyUsd: 5, onExceed: 'refuse' } }, 'schemaVersion'],
      [{ ...valid, credentials: { primary: { openai: credentialId } } }, 'schemaVersion'],
      [{ ...valid, toolPolicy: { current_time: 'maybe' } }, 'allow, ask, auto, or deny'],
      [{ ...valid, labels: ['Team A'] }, 'Labels'],
      [
        { ...valid, sharedSpaces: Array.from({ length: 9 }, (_, index) => `space-${index}`) },
        'sharedSpaces has at most 8 spaces',
      ],
    ] as const) {
      expect(() => parseInput(schema, invalid)).toThrow(TypeError)
      expect(() => parseInput(schema, invalid)).toThrow(message)
    }
  })
})

useMockModel()

function requestBody(index: number): string {
  const body = vi.mocked(globalThis.fetch).mock.calls[index]?.[1]?.body
  if (typeof body !== 'string') throw new Error(`Missing model request body ${index}`)
  return body
}

describe('agent configuration', () => {
  it('rejects a stale approved name without committing the bundled settings', async () => {
    const id = await newAgentId()
    const before = await exports.default.getConfig(id)
    const { displayName } = await exports.default.getAgent(id)
    await exports.default.renameAgent(id, { displayName: 'New name' })
    await expect(
      updateConfig(
        { env, db: management, models: createAgentModels(), source: 'system', now: Date.now() },
        id,
        {
          requestId: uuidv7(),
          expectedVersion: before.version,
          settings: { ...before.settings, systemPrompt: 'Short replies.' },
          rename: { expectedDisplayName: displayName, displayName: 'Stale rename' },
        },
      ),
    ).rejects.toThrow('fleet_mutation_changed: target display name changed')
    expect((await exports.default.getAgent(id)).displayName).toBe('New name')
    expect(await exports.default.getConfig(id)).toEqual(before)
  })

  it('applies a new version to the next model request and keeps it after eviction', async () => {
    const agentId = await newAgentId()
    const original = await desiredSettings(agentId)
    const written = await updateSettings(agentId, {
      model: { provider: 'openai', modelId: 'gpt-6-sol' },
      systemPrompt: 'You are a research assistant. Cite evidence.',
      thinkingLevel: 'low',
      tools: ['current_time'],
    })
    expect(written).toMatchObject({ version: 2, apply: { appliedVersion: 2 } })
    const other = await newAgentId()
    expect(await env.AGENTS.getByName(other).getConfig()).toMatchObject({
      model: original.model,
      systemPrompt: original.systemPrompt,
    })
    await evictDurableObject(env.AGENTS.getByName(agentId))
    expect(await env.AGENTS.getByName(agentId).getConfig()).toMatchObject({
      model: { provider: 'openai', modelId: 'gpt-6-sol' },
      tools: ['current_time'],
    })
    await exports.default.sendMessage(agentId, { requestId: 'configured', content: 'Hello' })
    await waitForAnswer(agentId, 'configured')
    expect(requestBody(0)).toContain('gpt-6-sol')
    expect(requestBody(0)).toContain('You are a research assistant. Cite evidence.')
    expect(requestBody(0)).toContain('Use natural Japanese for user-facing replies')
    expect(requestBody(0)).toContain('"name":"current_time"')
    expect(requestBody(0)).toContain('from current_time with dates')
    expect(requestBody(0)).not.toContain(original.systemPrompt)
    await expect
      .poll(async () => (await exports.default.snapshot(agentId)).snapshot.busy)
      .toBe(false)
    await updateSettings(agentId, { tools: [], systemPrompt: '' })
    await exports.default.sendMessage(agentId, { requestId: 'disabled', content: 'Again' })
    await waitForAnswer(agentId, 'disabled')
    expect(requestBody(1)).not.toContain('"name":"current_time"')
    expect(requestBody(1)).toMatch(/Updated system prompt section .*Leave out the weekday/u)
    expect(requestBody(1)).toContain('Use natural Japanese for user-facing replies')
    expect(requestBody(1)).toContain('unless the user explicitly requests another language')
    expect(requestBody(1)).toContain('memory_search')
    expect(requestBody(1)).toContain('remember')
  })

  it('tells the agent the time zone of the latest message, and ignores an unknown one', async () => {
    const { agentId } = await exports.default.createAgent({
      requestId: uuidv7(),
      displayName: 'Clock',
    })
    for (const [index, timezone] of ['Asia/Tokyo', 'Mars/Base'].entries()) {
      const requestId = `zone-${index}`
      await exports.default.sendMessage(agentId, { requestId, content: 'Hi', timezone })
      await waitForAnswer(agentId, requestId)
      expect(requestBody(index)).toContain('time zone is Asia/Tokyo')
      expect(requestBody(index)).toMatch(/Today is \w{3}, \d{2} \w{3} \d{4}\. /u)
      expect(requestBody(index)).not.toContain('Mars')
    }
  })

  it('tells an agent whether it can propose changes to other agents', async () => {
    const { agentId } = await exports.default.createAgent({
      requestId: uuidv7(),
      displayName: 'Settings',
    })
    await exports.default.sendMessage(agentId, { requestId: 'default', content: 'Hi' })
    await waitForAnswer(agentId, 'default')
    expect(requestBody(0)).toContain(
      'call inspect_agent with its name and then update_agent_config',
    )
    await updateSettings(agentId, { tools: ['current_time'] })
    await exports.default.sendMessage(agentId, { requestId: 'without', content: 'Hi' })
    await waitForAnswer(agentId, 'without')
    expect(requestBody(1)).toContain('You cannot change another agent either')
  })

  it.each(['deny', 'ask'] as const)(
    'stops telling the names of the others once the policy is %s',
    async (policy) => {
      const create = (displayName: string) =>
        exports.default.createAgent({ requestId: uuidv7(), displayName })
      const { agentId } = await create('Roster')
      await create('批評')
      await exports.default.sendMessage(agentId, { requestId: 'listed', content: 'Hi' })
      await waitForAnswer(agentId, 'listed')
      expect(requestBody(0)).toContain('The other agents are named:')
      expect(requestBody(0)).toContain('批評')
      await updateSettings(agentId, { toolPolicy: { discover_agents: policy } })
      await exports.default.sendMessage(agentId, { requestId: 'unlisted', content: 'Hi' })
      await waitForAnswer(agentId, 'unlisted')
      expect(requestBody(1)).toContain(String.raw`Removed system prompt section \"agents\"`)
    },
  )

  it('injects the agent current display name at runtime and reflects renames on the next turn', async () => {
    const created = await exports.default.createAgent({
      requestId: uuidv7(),
      displayName: 'Alpha Bird',
    })
    await exports.default.sendMessage(created.agentId, { requestId: 'name-before', content: 'Hi' })
    await waitForAnswer(created.agentId, 'name-before')
    expect(requestBody(0)).toContain('Use natural Japanese for user-facing replies')
    expect(requestBody(0)).toContain(String.raw`Your current name is \"Alpha Bird\".`)

    await expect
      .poll(async () => (await exports.default.snapshot(created.agentId)).snapshot.busy)
      .toBe(false)
    await exports.default.renameAgent(created.agentId, { displayName: 'ぴよ太' })
    await exports.default.sendMessage(created.agentId, {
      requestId: 'name-after',
      content: 'Hi again',
    })
    await waitForAnswer(created.agentId, 'name-after')
    expect(requestBody(1)).toContain(String.raw`Updated system prompt section \"identity\":`)
    expect(requestBody(1)).toContain(String.raw`Your current name is \"ぴよ太\".`)
  })

  it('rejects invalid settings without writing a version or changing the agent', async () => {
    const agentId = await newAgentId()
    using before = await env.AGENTS.getByName(agentId).getConfig()
    for (const invalid of [
      { model: { provider: 'unknown', modelId: 'unknown' } },
      { tools: ['unknown_tool'] },
      { tools: ['current_time', 'current_time'] },
      { systemPrompt: 'x'.repeat(64_001) },
    ]) {
      await expect(updateSettings(agentId, invalid)).rejects.toThrow()
    }
    const versions = await listConfigVersionRows(management, agentId, { limit: 50 })
    expect(versions.map((row) => row.version)).toEqual([1])
    expect(await env.AGENTS.getByName(agentId).getConfig()).toEqual(before)
  })
})

it('switches providers through a version and keeps the selection after eviction', async () => {
  const agentId = await newAgentId()
  const shownVersion = (await exports.default.getConfig(agentId)).version
  const first = await exports.default.sendMessage(agentId, {
    requestId: 'openai',
    content: 'Hello',
    expectedVersion: shownVersion,
  })
  await waitForAnswer(agentId, 'openai')
  await expect.poll(async () => (await exports.default.snapshot(agentId)).snapshot.busy).toBe(false)
  await updateSettings(agentId, { model: { provider: 'xai', modelId: 'grok-4.3' } })
  await evictDurableObject(env.AGENTS.getByName(agentId))
  expect((await env.AGENTS.getByName(agentId).getConfig()).model).toEqual({
    provider: 'xai',
    modelId: 'grok-4.3',
  })
  vi.mocked(fetch).mockClear()
  await expect(
    exports.default.sendMessage(agentId, {
      requestId: 'openai',
      content: 'Hello',
      expectedVersion: shownVersion,
    }),
  ).resolves.toEqual(first)
  expect(
    await rejectionInObject(env.AGENTS.getByName(agentId), (agent) =>
      agent.sendMessage({
        requestId: 'xai',
        content: 'Private draft',
        expectedVersion: shownVersion,
      }),
    ),
  ).toContain('stale_message_settings')
  expect(vi.mocked(fetch)).not.toHaveBeenCalled()
  await exports.default.sendMessage(agentId, { requestId: 'xai', content: 'Continue' })
  await waitForAnswer(agentId, 'xai')
  const call = vi.mocked(fetch).mock.calls.at(-1)
  if (!call) throw new Error('Expected a model request')
  const request = new Request(call[0], call[1])
  expect(request.url).toBe('https://api.x.ai/v1/responses')
  expect(request.headers.get('authorization')).toBe('Bearer xai-test-key')
  expect(await request.json()).toMatchObject({ model: 'grok-4.3' })
  const state = await exports.default.snapshot(agentId)
  expect(state.snapshot.messages.filter((message) => message.role === 'user')).toHaveLength(2)
})
