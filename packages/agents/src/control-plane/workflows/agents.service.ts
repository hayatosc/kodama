import type { Models } from '@earendil-works/pi-ai'
import * as v from 'valibot'
import type { MemoryModelEnv } from '../../agent/dedicated/memory/config.ts'
import { resumeMemberWorkspaceExtraction } from '../../agent/workspace/directory.ts'
import { requireProviderCredential } from '../../credentials/validation.ts'
import type { AgentEnv } from '../../env.ts'
import { errorText, isConstraintError, safeFailure } from '../../lib/errors.ts'
import { runBatch } from '../../lib/reylo.ts'
import { stableArgsJson } from '../../lib/stable-args-json.ts'
import { uuidv7 } from '../../lib/uuid.ts'
import type {
  AgentSettings,
  AgentStatus,
  AgentSummary,
  ApplyResult,
  AvatarChoice,
  ConfigVersion,
  ConfigWriteResult,
  CreateAgentRequest,
  RenameAgentRequest,
  RollbackConfigRequest,
  UpdateConfigRequest,
} from '../../protocol.ts'
import { VersionSchema } from '../../validation.ts'
import { auditByOpId, auditStatement } from '../audit.service.ts'
import {
  insertMainAgentIfAbsentStatement,
  isMainAgent,
  mainAgentState,
  setMainAgent,
} from '../main-agent.repository.ts'
import {
  defaultAgentSettings,
  parseSettings,
  parseStoredSettings,
  SETTINGS_SCHEMA_VERSION,
} from '../config.ts'
import type { AgentRow, ManagementDb, VersionRow } from '../db.ts'
import { CALLING_STATUSES } from '../lifecycle-rules.ts'
import {
  activateAgentStatement,
  agentWriteFence,
  commitMcpFenceAgentAssignmentStatement,
  insertAgentStatement,
  lifecycleAuditStatement,
  providerWriteFence,
  renameAgentStatement,
  updateAvatarStatement,
} from '../registry.repository.ts'
import { agentRow, listAgentRows, resolveAgentRef, summaryOf } from '../registry.service.ts'
import { insertConfigVersionStatement } from '../versions.repository.ts'
import { syncObject } from './lifecycle.service.ts'
import {
  reportApplied,
  versionRow,
  versionRows,
  writeVersionStatements,
} from '../versions.service.ts'

export type ManagementEnv = Pick<AgentEnv, 'AGENTS' | 'MANAGEMENT_DB'> & MemoryModelEnv

export interface ManagementCall {
  env: ManagementEnv
  db: ManagementDb
  models: Models
  source: 'operator' | 'system'
  now: number
}

function configVersionOf(row: VersionRow): ConfigVersion {
  return {
    version: row.version,
    settings: parseStoredSettings(JSON.parse(row.settingsJson)),
    source: row.source,
    ...(row.comment === null ? {} : { comment: row.comment }),
    createdAt: row.createdAt,
  }
}

async function readVersionSettings(
  db: ManagementDb,
  agentId: string,
  version: number,
): Promise<unknown> {
  const row = await versionRow(db, agentId, version)
  if (row === undefined) throw new TypeError(`Unknown version ${version} of agent ${agentId}`)
  return JSON.parse(row.settingsJson)
}

const PreviousConfigSchema = v.object({
  model: v.object({ provider: v.string() }),
  memoryPolicy: v.optional(v.object({ extract: v.boolean() })),
})

async function previousConfig(call: ManagementCall, agentId: string, version: number) {
  return v.parse(PreviousConfigSchema, await readVersionSettings(call.db, agentId, version))
}

async function pushVersion(
  env: ManagementEnv,
  db: ManagementDb,
  row: Pick<
    AgentRow,
    'agentId' | 'objectName' | 'appliedVersion' | 'status' | 'kind' | 'displayName'
  >,
  version: number,
  settings: AgentSettings,
): Promise<ApplyResult> {
  let apply: ApplyResult
  try {
    apply = await env.AGENTS.getByName(row.objectName).applyConfig({
      agentId: row.agentId,
      version,
      settings,
      ...(row.status === 'provisioning' &&
        row.kind === 'working' && { introductionName: row.displayName }),
    })
  } catch (error) {
    console.error(`Pushing version ${version} to agent ${row.agentId} failed`, safeFailure(error))
    return { state: 'failed', appliedVersion: row.appliedVersion }
  }
  if (apply.appliedVersion > row.appliedVersion) {
    await reportApplied(db, row.agentId, apply.appliedVersion)
  }
  return apply
}

export async function pushDesired(call: ManagementCall, agentId: string): Promise<ApplyResult> {
  const row = await agentRow(call.db, agentId)
  if (row.appliedVersion >= row.currentVersion) {
    return { state: 'stale', appliedVersion: row.appliedVersion }
  }
  if (isRemoved(row)) return { state: 'failed', appliedVersion: row.appliedVersion }
  const settings = parseSettings(
    call.models,
    await readVersionSettings(call.db, agentId, row.currentVersion),
  )
  return pushVersion(call.env, call.db, row, row.currentVersion, settings)
}

export async function finishProvisioning(call: ManagementCall, agentId: string): Promise<AgentRow> {
  const row = await agentRow(call.db, agentId)
  if (row.status !== 'provisioning') return row
  const settings = parseSettings(
    call.models,
    await readVersionSettings(call.db, agentId, row.currentVersion),
  )
  const apply = await pushVersion(call.env, call.db, row, row.currentVersion, settings)
  if (apply.appliedVersion < row.currentVersion) return agentRow(call.db, agentId)
  const active: AgentStatus = 'active'
  const at = Math.max(call.now, row.updatedAt + 1)
  const [, activated] = await runBatch(call.db, [
    lifecycleAuditStatement(call.db, {
      opId: `agent.activate:${agentId}`,
      at,
      source: call.source,
      action: 'agent.activate',
      agentId,
      expected: 'provisioning',
      expectedAt: row.updatedAt,
      detailJson: JSON.stringify({ from: 'provisioning', to: active }),
    }),
    activateAgentStatement(call.db, {
      status: active,
      updatedAt: at,
      expectedAt: row.updatedAt,
      agentId,
    }),
  ])
  const after = await agentRow(call.db, agentId)
  if (after.status === active) return syncObject(call, agentId)
  if ((activated?.meta.changes ?? 0) === 0 && after.status === 'provisioning')
    return finishProvisioning(call, agentId)
  return after
}

export async function createAgent(
  call: ManagementCall,
  request: Omit<CreateAgentRequest, 'settings'> & { settings?: unknown },
  seed = false,
  createdBy?: string,
  beforeCreate?: () => void,
  creatorVersion?: number,
  approvedMcp?: string[],
): Promise<AgentSummary> {
  const opId = seed ? 'agent.create:installation:seed' : `agent.create:${request.requestId}`
  const earlier = await auditByOpId(call.db, opId)
  if (earlier !== undefined) {
    const existing = await agentRow(call.db, earlier.targetId)
    if (seed && (existing.status === 'deleting' || existing.status === 'deleted')) {
      return summaryOf(existing)
    }
    return summaryOf(await finishProvisioning(call, earlier.targetId))
  }
  const settings = parseSettings(
    call.models,
    request.settings === undefined ? defaultAgentSettings(call.env) : request.settings,
  )
  if (settings.mcp?.length)
    throw new TypeError('MCP tools require explicit assignment after agent creation')
  const agentId = uuidv7(call.now)
  beforeCreate?.()
  try {
    await runBatch(call.db, [
      ...providerWriteFence(call.db, settings.model.provider, createdBy, creatorVersion),
      insertAgentStatement(call.db, {
        agentId,
        objectName: agentId,
        kind: 'working',
        displayName: request.displayName,
        slug: request.slug ?? null,
        ...(request.avatar && { avatarJson: JSON.stringify(request.avatar) }),
        status: 'provisioning',
        currentVersion: 1,
        createdAt: call.now,
        updatedAt: call.now,
      }),
      insertConfigVersionStatement(call.db, {
        agentId,
        version: 1,
        settingsJson: JSON.stringify(settings),
        schemaVersion: SETTINGS_SCHEMA_VERSION,
        source: call.source,
        comment: 'create',
        createdAt: call.now,
      }),
      auditStatement(call.db, {
        opId,
        at: call.now,
        source: call.source,
        action: 'agent.create',
        targetKind: 'agent',
        targetId: agentId,
        detail: {
          displayName: request.displayName,
          slug: request.slug,
          ...(createdBy === undefined ? {} : { createdBy }),
          ...(approvedMcp?.length ? { approvedMcp } : {}),
        },
      }),
      ...(seed ? [insertMainAgentIfAbsentStatement(call.db, agentId, call.now)] : []),
    ])
  } catch (error) {
    if (!isConstraintError(error)) throw error
    const replay = await auditByOpId(call.db, opId)
    if (replay !== undefined) {
      return summaryOf(await finishProvisioning(call, replay.targetId))
    }
    await requireProviderCredential(call.db, settings.model.provider)
    if (createdBy !== undefined) {
      const creator = await agentRow(call.db, createdBy)
      if (creator.kind !== 'working' || !CALLING_STATUSES.includes(creator.status))
        throw new Error(
          `agent_restricted: cannot create agents while ${createdBy} is ${creator.status}`,
        )
    }
    if (/agents\.slug/.test(errorText(error))) {
      throw new TypeError(`slug is taken: ${request.slug}`)
    }
    throw error
  }
  return summaryOf(await finishProvisioning(call, agentId))
}

export async function listAgents(
  call: ManagementCall,
  filter: { kind?: AgentRow['kind']; status?: AgentStatus },
): Promise<AgentSummary[]> {
  const state = await mainAgentState(call.db, call.now)
  const main = state.agentId
  return (await listAgentRows(call.db, filter)).map((row) => ({
    ...summaryOf(row),
    main: row.agentId === main,
    ...(row.agentId === main ? { mainGeneration: state.generation } : {}),
  }))
}

export async function mainAgent(call: ManagementCall) {
  return mainAgentState(call.db, call.now)
}

export async function reassignMainAgent(
  call: ManagementCall,
  request: { agentId: string; expectedAgentId?: string; expectedGeneration: number },
) {
  const result = await setMainAgent(call.db, request, call.now, call.source)
  if (result.status === 'conflict') {
    throw new TypeError('main_agent_conflict: main agent changed')
  }
  return mainAgent(call)
}

export async function checkMainAgent(call: ManagementCall, agentId: string): Promise<boolean> {
  return isMainAgent(call.db, agentId, call.now)
}

export async function getAgent(call: ManagementCall, agentId: string): Promise<AgentSummary> {
  return summaryOf(await agentRow(call.db, agentId))
}

export async function resolveAgent(call: ManagementCall, ref: string): Promise<AgentSummary> {
  return summaryOf(await resolveAgentRef(call.db, ref))
}

function renameStatements(call: ManagementCall, agentId: string, change: RenameAgentRequest) {
  return [
    renameAgentStatement(call.db, {
      displayName: change.displayName ?? null,
      updateSlug: change.slug === undefined ? 0 : 1,
      slug: change.slug ?? null,
      updatedAt: call.now,
      agentId,
    }),
    auditStatement(call.db, {
      opId: `agent.rename:${agentId}:${uuidv7(call.now)}`,
      at: call.now,
      source: call.source,
      action: 'agent.rename',
      targetKind: 'agent',
      targetId: agentId,
      detail: { ...change },
    }),
  ]
}

export async function renameAgent(
  call: ManagementCall,
  agentId: string,
  change: RenameAgentRequest,
  expectedDisplayName?: string,
): Promise<AgentSummary> {
  assertNotRemoved(await agentRow(call.db, agentId))
  const [fence, release] = agentWriteFence(call.db, agentId, expectedDisplayName)
  try {
    await runBatch(call.db, [fence, ...renameStatements(call, agentId, change), release])
  } catch (error) {
    if (isConstraintError(error) && /agents\.slug/.test(errorText(error))) {
      throw new TypeError(`slug is taken: ${change.slug}`)
    }
    if (isConstraintError(error)) {
      const current = await agentRow(call.db, agentId)
      assertNotRemoved(current)
      if (expectedDisplayName !== undefined && current.displayName !== expectedDisplayName)
        return getAgent(call, agentId)
    }
    throw error
  }
  return getAgent(call, agentId)
}

export async function setAgentAvatar(
  call: ManagementCall,
  agentId: string,
  avatar: AvatarChoice | null,
): Promise<AgentSummary> {
  assertNotRemoved(await agentRow(call.db, agentId))
  const [fence, release] = agentWriteFence(call.db, agentId)
  try {
    await runBatch(call.db, [
      fence,
      updateAvatarStatement(call.db, {
        agentId,
        avatarJson: avatar && JSON.stringify(avatar),
        updatedAt: call.now,
      }),
      auditStatement(call.db, {
        opId: `agent.avatar:${agentId}:${uuidv7(call.now)}`,
        at: call.now,
        source: call.source,
        action: 'agent.avatar',
        targetKind: 'agent',
        targetId: agentId,
        detail: { ...avatar },
      }),
      release,
    ])
  } catch (error) {
    if (isConstraintError(error)) assertNotRemoved(await agentRow(call.db, agentId))
    throw error
  }
  return getAgent(call, agentId)
}

function isRemoved(row: Pick<AgentRow, 'status'>): boolean {
  return row.status === 'deleting' || row.status === 'deleted'
}

function assertNotRemoved(row: Pick<AgentRow, 'agentId' | 'status'>): void {
  if (isRemoved(row)) throw new Error(`agent_unavailable: ${row.agentId} is ${row.status}`)
}

function versionConflict(agentId: string, expected: number): Error {
  return new Error(`version_conflict: agent ${agentId} is no longer at version ${expected}`)
}

interface ConfigRename {
  expectedDisplayName: string
  displayName: string
}

async function writeVersion(
  call: ManagementCall,
  agentId: string,
  write: {
    opId: string
    expected: number
    settings: unknown
    comment?: string
    rollbackOf?: number
    validateModel?: boolean
    rename?: ConfigRename
  },
): Promise<ConfigWriteResult> {
  const applyIfDesired = async (
    version: number,
    settings: AgentSettings,
    previous: v.InferOutput<typeof PreviousConfigSchema>,
  ): Promise<ConfigWriteResult> => {
    const row = await agentRow(call.db, agentId)
    if (isRemoved(row))
      return { version, apply: { state: 'failed', appliedVersion: row.appliedVersion } }
    if (row.currentVersion !== version)
      return { version, apply: { state: 'stale', appliedVersion: row.appliedVersion } }
    if (
      write.validateModel === false &&
      !call.models.getModel(settings.model.provider, settings.model.modelId)
    )
      return { version, apply: { state: 'failed', appliedVersion: row.appliedVersion } }
    const apply = await pushVersion(call.env, call.db, row, version, settings)
    if (
      row.status === 'active' &&
      previous.memoryPolicy?.extract === false &&
      settings.memoryPolicy.extract
    ) {
      try {
        await resumeMemberWorkspaceExtraction(call.env, agentId)
      } catch (error) {
        console.warn('Workspace extraction wake failed', agentId, safeFailure(error))
        try {
          await call.env.AGENTS.getByName(row.objectName).deferWorkspaceExtraction()
        } catch (retryError) {
          console.error(
            'Scheduling workspace extraction retry failed',
            agentId,
            safeFailure(retryError),
          )
        }
      }
    }
    return { version, apply }
  }
  const replayed = async (): Promise<ConfigWriteResult | undefined> => {
    const audit = await auditByOpId(call.db, write.opId)
    if (audit === undefined) return undefined
    const { version, comment, rollbackOf, rename } = v.parse(
      v.object({
        version: VersionSchema,
        comment: v.optional(v.string()),
        rollbackOf: v.optional(VersionSchema),
        rename: v.optional(v.object({ expectedDisplayName: v.string(), displayName: v.string() })),
      }),
      JSON.parse(audit.detailJson),
    )
    if (version !== write.expected + 1) throw versionConflict(agentId, write.expected)
    const settings = parseStoredSettings(await readVersionSettings(call.db, agentId, version))
    if (
      comment !== write.comment ||
      rollbackOf !== write.rollbackOf ||
      rename?.expectedDisplayName !== write.rename?.expectedDisplayName ||
      rename?.displayName !== write.rename?.displayName ||
      stableArgsJson(settings) !== stableArgsJson(parseStoredSettings(write.settings))
    )
      throw new TypeError('Request ID already used for a different configuration edit')
    return applyIfDesired(version, settings, await previousConfig(call, agentId, write.expected))
  }
  assertNotRemoved(await agentRow(call.db, agentId))
  const earlier = await replayed()
  if (earlier !== undefined) return earlier
  const row = await agentRow(call.db, agentId)
  if (row.currentVersion !== write.expected) {
    const replay = await replayed()
    if (replay !== undefined) return replay
    throw versionConflict(agentId, write.expected)
  }
  const settings =
    write.validateModel === false
      ? parseStoredSettings(write.settings)
      : parseSettings(call.models, write.settings)
  if (
    row.kind === 'dedicated' &&
    Object.values(settings.toolPolicy ?? {}).some((policy) => policy === 'ask' || policy === 'auto')
  ) {
    throw new TypeError('Dedicated agent tool policies must be allow or deny')
  }
  const previous = await previousConfig(call, agentId, row.currentVersion)
  const changesProvider = previous.model.provider !== settings.model.provider
  const mcpFences = (settings.mcp ?? []).map((selected) => {
    if (row.kind !== 'working') throw new Error('mcp_agent_unavailable')
    return commitMcpFenceAgentAssignmentStatement(call.db, {
      operationId: uuidv7(),
      agentId,
      toolId: selected.toolId,
      serverId: selected.serverId,
      serverRevision: selected.serverRevision,
      digest: selected.digest,
      credentialId: selected.credentialId,
      createdAt: Date.now(),
    })
  })
  const detail = {
    ...(write.comment === undefined ? {} : { comment: write.comment }),
    ...(write.rollbackOf === undefined ? {} : { rollbackOf: write.rollbackOf }),
    ...(write.rename && { rename: write.rename }),
  }
  const [fence, release] = agentWriteFence(call.db, agentId, write.rename?.expectedDisplayName)
  try {
    await runBatch(call.db, [
      fence,
      ...(changesProvider ? providerWriteFence(call.db, settings.model.provider) : []),
      ...writeVersionStatements(
        call.db,
        { source: call.source, now: call.now, opId: write.opId },
        agentId,
        write.expected,
        settings,
        detail,
      ),
      ...(write.rename
        ? renameStatements(call, agentId, { displayName: write.rename.displayName })
        : []),
      ...mcpFences,
      release,
    ])
  } catch (error) {
    if (!isConstraintError(error)) throw error
    const current = await agentRow(call.db, agentId)
    assertNotRemoved(current)
    const replay = await replayed()
    if (replay !== undefined) return replay
    if (write.rename && current.displayName !== write.rename.expectedDisplayName)
      throw new TypeError(
        'fleet_mutation_changed: target display name changed after approval; inspect_agent and propose again',
      )
    if (/mcp_commit_authorized/u.test(errorText(error)))
      throw new Error('mcp_assignment_invalid: remove or reassign the unavailable MCP selection')
    if (changesProvider) await requireProviderCredential(call.db, settings.model.provider)
    throw versionConflict(agentId, write.expected)
  }
  return applyIfDesired(write.expected + 1, settings, previous)
}

export function updateConfig(
  call: ManagementCall,
  agentId: string,
  request: Omit<UpdateConfigRequest, 'settings'> & { settings: unknown; rename?: ConfigRename },
): Promise<ConfigWriteResult> {
  return writeVersion(call, agentId, {
    opId: `agent.config:${agentId}:${request.requestId}`,
    expected: request.expectedVersion,
    settings: request.settings,
    ...(request.rename && { rename: request.rename }),
    ...(request.comment === undefined ? {} : { comment: request.comment }),
  })
}

export function migrateConfigMetadata(
  call: ManagementCall,
  agentId: string,
  request: Omit<UpdateConfigRequest, 'settings'> & { settings: unknown },
): Promise<ConfigWriteResult> {
  return writeVersion(call, agentId, {
    opId: `agent.config:${agentId}:${request.requestId}`,
    expected: request.expectedVersion,
    settings: request.settings,
    validateModel: false,
    ...(request.comment === undefined ? {} : { comment: request.comment }),
  })
}

export async function rollbackConfig(
  call: ManagementCall,
  agentId: string,
  request: RollbackConfigRequest,
): Promise<ConfigWriteResult> {
  return writeVersion(call, agentId, {
    opId: `agent.config:${agentId}:${request.requestId}`,
    expected: request.expectedVersion,
    settings: await readVersionSettings(call.db, agentId, request.toVersion),
    comment: request.comment ?? `rollback to version ${request.toVersion}`,
    rollbackOf: request.toVersion,
  })
}

export async function currentConfig(call: ManagementCall, agentId: string) {
  const row = await agentRow(call.db, agentId)
  assertNotRemoved(row)
  const stored = await versionRow(call.db, agentId, row.currentVersion)
  if (stored === undefined) throw new TypeError(`Agent ${agentId} has no configuration version`)
  return { row, config: configVersionOf(stored) }
}

export async function getConfig(call: ManagementCall, agentId: string): Promise<ConfigVersion> {
  return (await currentConfig(call, agentId)).config
}

const HISTORY_PAGE = { default: 20, max: 100 }

export async function configHistory(
  call: ManagementCall,
  agentId: string,
  page: { before?: number; limit?: number },
): Promise<ConfigVersion[]> {
  assertNotRemoved(await agentRow(call.db, agentId))
  const limit = Math.min(page.limit ?? HISTORY_PAGE.default, HISTORY_PAGE.max)
  const rows = await versionRows(call.db, agentId, {
    limit,
    ...(page.before === undefined ? {} : { before: page.before }),
  })
  return rows.map(configVersionOf)
}
