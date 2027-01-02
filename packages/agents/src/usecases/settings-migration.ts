import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from 'cloudflare:workers'
import type { AgentEnv } from '../env.ts'
import { safeFailure } from '../shared/errors.ts'
import { MEMORY_AGENT_ID } from '../domains/memory/jobs.ts'
import type { ConfigVersion } from '../protocol.ts'
import { managementDb } from '../domains/registry/db.ts'
import { createAgentModels } from '../domains/model-catalog/models.ts'
import { hadAnyTool, listSettingsMigrationCandidates } from '../domains/registry/versions.ts'
import { currentConfig, migrateConfigMetadata, pushDesired } from '../domains/registry/agents.ts'
import type { ManagementCall } from '../domains/registry/call.ts'
import { reconcileMemoryPreset } from './seed.ts'
import { legacyDefaultTools } from '../domains/registry/config.ts'
import { WORKSPACE_DISCOVERY_TOOLS } from '../protocol/tool-policy.ts'
import { HANDOFF_TOOLS } from '../protocol/tool-policy.ts'
import { isReadOnlyMcpTool } from '../domains/mcp/registration/definitions.ts'
import { queries } from '../domains/registry/queries/index.ts'

const PAGE_SIZE = 20

export async function inheritedReadAsks(
  db: ManagementCall['db'],
  agentId: string,
  version: number,
) {
  const rows = await queries.listInheritedReadAsks.run(db, { agentId, version })
  return new Set(
    rows
      .filter((row) => isReadOnlyMcpTool(row.endpoint, false, row.definitionJson))
      .map((row) => row.modelName),
  )
}

export async function migrateAgentSettings(
  call: ManagementCall,
  agentId: string,
  retryVersion?: number,
) {
  const { row, config } = await currentConfig(call, agentId)
  if (row.status !== 'active' && row.status !== 'paused') return
  if (agentId !== MEMORY_AGENT_ID && row.kind !== 'working') return
  const write =
    agentId === MEMORY_AGENT_ID
      ? await reconcileMemoryPreset(call, row.displayName, config)
      : await migrateReadAsks(call, agentId, config)
  if (!write && retryVersion !== config.version) return
  const { model } = config.settings
  if (!call.models.getModel(model.provider, model.modelId)) {
    console.warn(`Settings migrated for ${agentId}; live application requires a replacement model`)
    return
  }
  // A previous attempt may have committed the version before the object received it.
  const apply = write?.apply ?? (await pushDesired(call, agentId))
  return apply.state
}

async function migrateReadAsks(
  call: ManagementCall,
  agentId: string,
  { settings, version }: ConfigVersion,
) {
  const inherited = await inheritedReadAsks(call.db, agentId, version)
  const legacy = legacyDefaultTools()
  const legacySet = new Set(legacy)
  const discoverySet = new Set<string>(WORKSPACE_DISCOVERY_TOOLS)
  const legacyDefault =
    settings.tools.length === legacy.length && settings.tools.every((tool) => legacySet.has(tool))
  const discoveryMigrated =
    !legacyDefault &&
    settings.tools.length === legacy.length + WORKSPACE_DISCOVERY_TOOLS.length &&
    WORKSPACE_DISCOVERY_TOOLS.every((name) => settings.tools.includes(name)) &&
    settings.tools.every((tool) => legacySet.has(tool) || discoverySet.has(tool))
  const explicitDiscoveryPolicy = WORKSPACE_DISCOVERY_TOOLS.some((name) =>
    Object.hasOwn(settings.toolPolicy ?? {}, name),
  )
  const explicitHandoffPolicy = HANDOFF_TOOLS.some((name) =>
    Object.hasOwn(settings.toolPolicy ?? {}, name),
  )
  const missingDiscovery =
    legacyDefault &&
    !explicitDiscoveryPolicy &&
    !(await hadAnyTool(call.db, agentId, WORKSPACE_DISCOVERY_TOOLS))
      ? WORKSPACE_DISCOVERY_TOOLS.filter((name) => !settings.tools.includes(name))
      : []
  const missingHandoff =
    (legacyDefault || discoveryMigrated) &&
    !explicitHandoffPolicy &&
    !(await hadAnyTool(call.db, agentId, HANDOFF_TOOLS))
      ? HANDOFF_TOOLS.filter((name) => !settings.tools.includes(name))
      : []
  const missing = [...missingDiscovery, ...missingHandoff]
  if (!inherited.size && missing.length === 0) return
  const toolPolicy = { ...settings.toolPolicy }
  for (const name of inherited) delete toolPolicy[name]
  return migrateConfigMetadata(call, agentId, {
    requestId: inherited.size
      ? `migrate:inherited-read-asks:v${version}`
      : missingDiscovery.length > 0
        ? 'migrate:workspace-discovery-tools:v1'
        : 'migrate:handoff-tools:v1',
    expectedVersion: version,
    settings: {
      ...settings,
      tools: missing.length === 0 ? settings.tools : [...settings.tools, ...missing],
      toolPolicy,
    },
    comment: 'Enable workspace discovery read tools and remove inherited MCP read confirmations',
  })
}

export async function migrateSettingsPage(
  call: ManagementCall,
  cursor: string,
  onlyAgent: string | null = null,
) {
  const rows = await listSettingsMigrationCandidates(call.db, {
    cursor,
    limit: PAGE_SIZE + 1,
    memoryAgentId: MEMORY_AGENT_ID,
    onlyAgent,
  })
  const failed: string[] = []
  for (const { agentId, retryVersion } of rows.slice(0, PAGE_SIZE)) {
    try {
      const state = await migrateAgentSettings(call, agentId, retryVersion)
      if (state === 'failed') throw new Error(`Failed to apply settings for ${agentId}`)
    } catch (error) {
      if (onlyAgent) throw error
      console.warn(`Settings migration failed for ${agentId}`, safeFailure(error))
      failed.push(agentId)
    }
  }
  const next = rows.length > PAGE_SIZE ? rows[PAGE_SIZE - 1]?.agentId : undefined
  return { next, failed }
}

export class SettingsMigration extends WorkflowEntrypoint<AgentEnv> {
  override async run(_event: WorkflowEvent<unknown>, step: WorkflowStep) {
    const call = (): ManagementCall => ({
      env: this.env,
      db: managementDb(this.env.MANAGEMENT_DB),
      models: createAgentModels(),
      source: 'system',
      now: Date.now(),
    })
    const retries = { limit: 3, delay: '2 seconds', backoff: 'exponential' } as const
    const failed: string[] = []
    let cursor: string | undefined = ''
    for (let page = 1; cursor !== undefined; page++) {
      const after: string = cursor
      const result = await step.do(`Migrate settings page ${page}`, { retries }, () =>
        migrateSettingsPage(call(), after),
      )
      failed.push(...result.failed)
      cursor = result.next
    }
    let outstanding = 0
    for (const agentId of failed) {
      try {
        await step.do(`Retry settings for ${agentId}`, { retries }, () =>
          migrateSettingsPage(call(), '', agentId),
        )
      } catch {
        outstanding++
      }
    }
    if (outstanding) throw new Error(`Settings migration failed for ${outstanding} agents`)
  }
}
