import { introspectWorkflowInstance } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterEach, beforeAll, expect, it, vi } from 'vite-plus/test'
import { Agent } from '../domains/agent/agent.ts'
import { uuidv7 } from '../shared/uuid.ts'
import { MEMORY_AGENT_ID } from '../domains/memory/jobs.ts'
import { credentialCall } from '../testing/credentials.ts'
import { management, newAgentId, seedOnce, updateSettings } from '../testing/management.ts'
import { retireModel } from '../testing/model.ts'
import { updateAgentStatus } from '../testing/test-db.ts'
import { defaultAgentSettings, legacyDefaultTools } from '../domains/registry/config.ts'
import { WORKSPACE_DISCOVERY_TOOLS } from '../domains/workspaces/discovery-tools.ts'
import { HANDOFF_TOOLS } from '../domains/workspaces/handoff-tools.ts'
import { findAgentById } from '../domains/registry/registry-db.ts'
import { getConfig } from '../domains/registry/agents.ts'
import { migrateSettingsPage } from './settings-migration.ts'

beforeAll(seedOnce)
afterEach(() => vi.restoreAllMocks())

async function deploySettings() {
  const id = crypto.randomUUID()
  await using instance = await introspectWorkflowInstance(env.TEST_SETTINGS_MIGRATION, id)
  await env.TEST_SETTINGS_MIGRATION.create({ id })
  await instance.waitForStatus('complete')
}

it('checks the fleet with one query when there are no candidates', async () => {
  await newAgentId()
  const call = credentialCall()
  const prepare = vi.spyOn(call.db, 'prepare')
  expect(await migrateSettingsPage(call, '')).toEqual({ next: undefined, failed: [] })
  expect(prepare).toHaveBeenCalledTimes(1)
})

it('migrates legacy settings during deployment without a config read and only once', async () => {
  const call = credentialCall()
  const { version } = await getConfig(call, MEMORY_AGENT_ID)
  await management
    .prepare(
      "UPDATE agent_config_versions SET settings_json = json_remove(settings_json, '$.preset') WHERE agent_id = ? AND version = ?",
    )
    .bind(MEMORY_AGENT_ID, version)
    .run()
  await updateAgentStatus(management, { agentId: MEMORY_AGENT_ID, status: 'archived' })
  await deploySettings()
  expect((await getConfig(call, MEMORY_AGENT_ID)).version).toBe(version)
  await updateAgentStatus(management, { agentId: MEMORY_AGENT_ID, status: 'active' })
  vi.spyOn(Agent.prototype, 'applyConfig').mockRejectedValueOnce(new Error('push lost'))
  await deploySettings()
  expect((await findAgentById(management, MEMORY_AGENT_ID))?.appliedVersion).toBe(version + 1)
  const migrated = await getConfig(call, MEMORY_AGENT_ID)
  expect(migrated.version).toBe(version + 1)
  expect(migrated.settings.preset?.id).toBe('memory-agent')
  await deploySettings()
  expect(await getConfig(call, MEMORY_AGENT_ID)).toEqual(migrated)
})

it('retains retired models without blocking metadata writes or retrying invalid pushes', async () => {
  const call = { ...credentialCall(), source: 'system' as const }
  const { version, settings } = await getConfig(call, MEMORY_AGENT_ID)
  retireModel(call.models, settings.model.provider, settings.model.modelId)
  await management
    .prepare(
      "UPDATE agent_config_versions SET settings_json = json_remove(settings_json, '$.preset') WHERE agent_id = ? AND version = ?",
    )
    .bind(MEMORY_AGENT_ID, version)
    .run()
  const apply = vi.spyOn(Agent.prototype, 'applyConfig')
  const warn = vi.spyOn(console, 'warn')
  await migrateSettingsPage(call, '')
  await migrateSettingsPage(call, '')
  expect(apply).not.toHaveBeenCalled()
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('replacement model'))
  expect(await getConfig(call, MEMORY_AGENT_ID)).toMatchObject({ version: version + 1, settings })
  await deploySettings()
  expect((await findAgentById(management, MEMORY_AGENT_ID))?.appliedVersion).toBe(version + 1)
})

it('continues past a full page of explicit asks without rewriting them', async () => {
  const modelName = 'mcp_0123456789abcdef0123_0123456789abcdef0123'
  const settings = {
    ...defaultAgentSettings(env),
    mcp: [
      {
        serverId: uuidv7(),
        serverRevision: 1,
        toolId: uuidv7(),
        credentialId: uuidv7(),
        modelName,
        digest: 'a'.repeat(64),
        readOnly: true,
      },
    ],
    toolPolicy: { [modelName]: 'ask' as const },
  }
  const ids = Array.from({ length: 21 }, () => uuidv7()).sort()
  for (const id of ids) await newAgentId(id, settings)
  await management.batch([
    management
      .prepare('UPDATE agent_config_versions SET version = 2 WHERE agent_id BETWEEN ? AND ?')
      .bind(ids[0], ids.at(-1)),
    management
      .prepare('UPDATE agents SET current_version = 2 WHERE agent_id BETWEEN ? AND ?')
      .bind(ids[0], ids.at(-1)),
  ])
  const id = crypto.randomUUID()
  await using instance = await introspectWorkflowInstance(env.TEST_SETTINGS_MIGRATION, id)
  await env.TEST_SETTINGS_MIGRATION.create({ id })
  await instance.waitForStatus('complete')
  expect(await instance.waitForStepResult({ name: 'Migrate settings page 1' })).toMatchObject({
    next: ids[19],
    failed: [],
  })
  expect(await instance.waitForStepResult({ name: 'Migrate settings page 2' })).toMatchObject({
    failed: [],
  })
  for (const agentId of ids)
    expect((await findAgentById(management, agentId))?.currentVersion).toBe(2)

  const { version } = await getConfig(credentialCall(), MEMORY_AGENT_ID)
  await management
    .prepare(
      "UPDATE agent_config_versions SET settings_json = json_remove(settings_json, '$.preset') WHERE agent_id = ? AND version = ?",
    )
    .bind(MEMORY_AGENT_ID, version)
    .run()
  const push = vi.spyOn(Agent.prototype, 'applyConfig').mockRejectedValue(new Error('offline'))
  const retryId = crypto.randomUUID()
  await using failed = await introspectWorkflowInstance(env.TEST_SETTINGS_MIGRATION, retryId)
  await failed.modify((m) => m.disableRetryDelays())
  await env.TEST_SETTINGS_MIGRATION.create({ id: retryId })
  await failed.waitForStatus('errored')
  expect(await failed.waitForStepResult({ name: 'Migrate settings page 1' })).toMatchObject({
    next: ids[18],
    failed: [MEMORY_AGENT_ID],
  })
  expect(await failed.waitForStepResult({ name: 'Migrate settings page 2' })).toMatchObject({
    failed: [],
  })
  expect(push.mock.calls.length).toBeGreaterThan(1)
  expect((await getConfig(credentialCall(), MEMORY_AGENT_ID)).version).toBe(version + 1)
})

it('migrates legacy default tools once and preserves explicit deny or deletion', async () => {
  const call = { ...credentialCall(), source: 'system' as const }
  const id = uuidv7()
  await newAgentId(id, { ...defaultAgentSettings(env), tools: legacyDefaultTools() })
  await migrateSettingsPage(call, '', id)
  const migrated = await getConfig(call, id)
  expect(migrated.version).toBe(2)
  expect(migrated.settings.tools).toEqual([
    ...legacyDefaultTools(),
    ...WORKSPACE_DISCOVERY_TOOLS,
    ...HANDOFF_TOOLS,
  ])
  await migrateSettingsPage(call, '', id)
  expect((await getConfig(call, id)).version).toBe(2)

  await updateSettings(id, {
    tools: migrated.settings.tools.filter((tool) => tool !== 'discover_workspaces'),
  })
  const afterDelete = await getConfig(call, id)
  await migrateSettingsPage(call, '', id)
  const preserved = await getConfig(call, id)
  expect(preserved.version).toBe(afterDelete.version)
  expect(preserved.settings.tools).not.toContain('discover_workspaces')

  const denyId = uuidv7()
  await newAgentId(denyId, {
    ...defaultAgentSettings(env),
    tools: legacyDefaultTools(),
    toolPolicy: { discover_workspaces: 'deny' },
  })
  await migrateSettingsPage(call, '', denyId)
  const denied = await getConfig(call, denyId)
  expect(denied.version).toBe(2)
  expect(denied.settings.tools).toEqual([...legacyDefaultTools(), ...HANDOFF_TOOLS])
  expect(denied.settings.toolPolicy?.discover_workspaces).toBe('deny')
  await migrateSettingsPage(call, '', denyId)
  expect(await getConfig(call, denyId)).toEqual(denied)

  const blocked = await newAgentId(uuidv7(), {
    ...defaultAgentSettings(env),
    tools: legacyDefaultTools(),
    toolPolicy: { discover_workspaces: 'deny', confirm_handoff: 'deny' },
  })
  await migrateSettingsPage(call, '', blocked)
  expect((await getConfig(call, blocked)).version).toBe(1)
})

it('does not restore discovery tools that the operator removed', async () => {
  const call = { ...credentialCall(), source: 'system' as const }
  const id = uuidv7()
  await newAgentId(id, defaultAgentSettings(env))
  await updateSettings(id, { tools: legacyDefaultTools() })
  const removed = await getConfig(call, id)
  await migrateSettingsPage(call, '', id)
  expect(await getConfig(call, id)).toEqual(removed)
})

it('does not restore handoff tools that the operator removed', async () => {
  const call = { ...credentialCall(), source: 'system' as const }
  const id = uuidv7()
  await newAgentId(id, defaultAgentSettings(env))
  await updateSettings(id, { tools: [...legacyDefaultTools(), ...WORKSPACE_DISCOVERY_TOOLS] })
  const removed = await getConfig(call, id)
  await migrateSettingsPage(call, '', id)
  expect(await getConfig(call, id)).toEqual(removed)
})
