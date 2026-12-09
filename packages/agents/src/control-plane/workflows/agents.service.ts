/**
 * The management flows of the agent registry and configuration versions. Each takes the call
 * `AgentService` authorized and the already-validated input.
 *
 * @see docs/agents.md — Management RPC
 *
 * @module
 */
import type { Models } from '@earendil-works/pi-ai'
import * as v from 'valibot'
import type { MemoryModelEnv } from '../../agent/dedicated/memory/config.ts'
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
  defaultAgentSettings,
  parseSettings,
  parseStoredSettings,
  SETTINGS_SCHEMA_VERSION,
} from '../config.ts'
import type { AgentRow, ManagementDb, VersionRow } from '../db.ts'
import { CALLING_STATUSES } from '../lifecycle.ts'
import {
  activateAgentStatement,
  agentWriteFence,
  commitMcpFenceAgentAssignmentStatement,
  insertAgentStatement,
  lifecycleAuditStatement,
  providerWriteFence,
  renameAgentStatement,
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

/** The bindings and variables the management flows use. */
export type ManagementEnv = Pick<AgentEnv, 'AGENTS' | 'MANAGEMENT_DB'> & MemoryModelEnv

/** What every management flow receives. */
export interface ManagementCall {
  env: ManagementEnv
  db: ManagementDb
  models: Models
  /** Recorded by the host, never used as a user identity or permission. */
  source: 'operator' | 'system'
  now: number
}

/** A stored version as `AgentService` returns it. */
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

const StoredProviderSchema = v.object({ model: v.object({ provider: v.string() }) })

/**
 * The provider a stored version names, read without checking its model against the current catalog,
 * so a catalog that no longer has that model does not block writing a replacement.
 */
async function storedProvider(call: ManagementCall, agentId: string, version: number) {
  return v.parse(StoredProviderSchema, await readVersionSettings(call.db, agentId, version)).model
    .provider
}

/**
 * Push one version to the agent's object and record what it applied. The registry write is the
 * commitment; a lost or failed push is applied later, when the object opens or at reconciliation.
 */
export async function pushVersion(
  env: ManagementEnv,
  db: ManagementDb,
  row: Pick<AgentRow, 'agentId' | 'objectName' | 'appliedVersion'>,
  version: number,
  settings: AgentSettings,
): Promise<ApplyResult> {
  let apply: ApplyResult
  try {
    apply = await env.AGENTS.getByName(row.objectName).applyConfig({
      agentId: row.agentId,
      version,
      settings,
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

/**
 * Push an agent's desired version if its object has not applied it yet.
 *
 * @throws {@link TypeError} When the agent is unknown.
 */
export async function pushDesired(call: ManagementCall, agentId: string): Promise<ApplyResult> {
  const row = await agentRow(call.db, agentId)
  if (row.appliedVersion >= row.currentVersion) {
    return { state: 'stale', appliedVersion: row.appliedVersion }
  }
  // A removed agent never applies its desired version.
  if (isRemoved(row)) return { state: 'failed', appliedVersion: row.appliedVersion }
  const settings = parseSettings(
    call.models,
    await readVersionSettings(call.db, agentId, row.currentVersion),
  )
  return pushVersion(call.env, call.db, row, row.currentVersion, settings)
}

/**
 * Push the first version to a provisioning agent and activate it; repeating it is harmless.
 *
 * @returns The agent's row after the attempt; still `provisioning` when the push did not apply.
 */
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
    // Written only when the activation itself lands: a delete first leaves no activation.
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
  // Another write, such as a rename, landed first: activate again from the latest row.
  if ((activated?.meta.changes ?? 0) === 0 && after.status === 'provisioning')
    return finishProvisioning(call, agentId)
  return after
}

/**
 * Create a working agent: a new UUID v7, then the registry row (`provisioning`), version 1, the
 * audit row in one batch; then initialize the object and activate it.
 * Every working agent belongs to this single-operator installation.
 *
 * @throws {@link TypeError} When the settings are invalid or the slug is taken.
 */
export async function createAgent(
  call: ManagementCall,
  request: Omit<CreateAgentRequest, 'settings'> & { settings?: unknown },
  seed = false,
  /** The agent whose `create_agent` call this is, recorded in the audit row. */
  createdBy?: string,
  beforeCreate?: () => void,
): Promise<AgentSummary> {
  const opId = seed ? 'agent.create:installation:seed' : `agent.create:${request.requestId}`
  const earlier = await auditByOpId(call.db, opId)
  if (earlier !== undefined) {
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
      ...providerWriteFence(call.db, settings.model.provider, createdBy),
      insertAgentStatement(call.db, {
        agentId,
        objectName: agentId,
        kind: 'working',
        displayName: request.displayName,
        slug: request.slug ?? null,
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
        },
      }),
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

/** Registry rows, newest first. */
export async function listAgents(
  call: ManagementCall,
  filter: { kind?: AgentRow['kind']; status?: AgentStatus },
): Promise<AgentSummary[]> {
  return (await listAgentRows(call.db, filter)).map(summaryOf)
}

/**
 * One registry row.
 *
 * @throws {@link TypeError} When the registry has no such agent.
 */
export async function getAgent(call: ManagementCall, agentId: string): Promise<AgentSummary> {
  return summaryOf(await agentRow(call.db, agentId))
}

/**
 * The registry row a person named: a UUID, a slug, or a unique UUID prefix.
 *
 * @throws {@link TypeError} When nothing matches, or a prefix is ambiguous.
 */
export async function resolveAgent(call: ManagementCall, ref: string): Promise<AgentSummary> {
  return summaryOf(await resolveAgentRef(call.db, ref))
}

/**
 * Change the display name or slug. The agent's ID, object, memory, and history are untouched, and
 * no version is written.
 *
 * @throws {@link TypeError} When the agent is unknown or the slug is taken.
 */
export async function renameAgent(
  call: ManagementCall,
  agentId: string,
  change: RenameAgentRequest,
): Promise<AgentSummary> {
  assertNotRemoved(await agentRow(call.db, agentId))
  const [fence, release] = agentWriteFence(call.db, agentId)
  try {
    await runBatch(call.db, [
      fence,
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
      release,
    ])
  } catch (error) {
    if (isConstraintError(error) && /agents\.slug/.test(errorText(error))) {
      throw new TypeError(`slug is taken: ${change.slug}`)
    }
    if (isConstraintError(error)) assertNotRemoved(await agentRow(call.db, agentId))
    throw error
  }
  return getAgent(call, agentId)
}

/** Whether a deleted agent's row; it takes no more versions, names, or pushes. */
function isRemoved(row: Pick<AgentRow, 'status'>): boolean {
  return row.status === 'deleting' || row.status === 'deleted'
}

/**
 * @throws {@link Error} Starting `agent_unavailable:`, when the agent is deleting or deleted.
 */
function assertNotRemoved(row: Pick<AgentRow, 'agentId' | 'status'>): void {
  if (isRemoved(row)) throw new Error(`agent_unavailable: ${row.agentId} is ${row.status}`)
}

function versionConflict(agentId: string, expected: number): Error {
  return new Error(`version_conflict: agent ${agentId} is no longer at version ${expected}`)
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
  },
): Promise<ConfigWriteResult> {
  const applyIfDesired = async (
    version: number,
    settings: AgentSettings,
  ): Promise<ConfigWriteResult> => {
    const row = await agentRow(call.db, agentId)
    if (isRemoved(row))
      return { version, apply: { state: 'failed', appliedVersion: row.appliedVersion } }
    // The receipt identifies the edit; only the registry's desired version may be pushed.
    if (row.currentVersion !== version)
      return { version, apply: { state: 'stale', appliedVersion: row.appliedVersion } }
    return { version, apply: await pushVersion(call.env, call.db, row, version, settings) }
  }
  const replayed = async (): Promise<ConfigWriteResult | undefined> => {
    const audit = await auditByOpId(call.db, write.opId)
    if (audit === undefined) return undefined
    const { version, comment, rollbackOf } = v.parse(
      v.object({
        version: VersionSchema,
        comment: v.optional(v.string()),
        rollbackOf: v.optional(VersionSchema),
      }),
      JSON.parse(audit.detailJson),
    )
    if (version !== write.expected + 1) throw versionConflict(agentId, write.expected)
    const settings = parseStoredSettings(await readVersionSettings(call.db, agentId, version))
    if (
      comment !== write.comment ||
      rollbackOf !== write.rollbackOf ||
      stableArgsJson(settings) !== stableArgsJson(parseStoredSettings(write.settings))
    )
      throw new TypeError('Request ID already used for a different configuration edit')
    return applyIfDesired(version, settings)
  }
  assertNotRemoved(await agentRow(call.db, agentId))
  const earlier = await replayed()
  if (earlier !== undefined) return earlier
  const row = await agentRow(call.db, agentId)
  if (row.currentVersion !== write.expected) {
    // An identical edit may have committed between the receipt and registry reads.
    const replay = await replayed()
    if (replay !== undefined) return replay
    throw versionConflict(agentId, write.expected)
  }
  const settings = parseSettings(call.models, write.settings)
  if (
    row.kind === 'dedicated' &&
    Object.values(settings.toolPolicy ?? {}).some((policy) => policy === 'ask' || policy === 'auto')
  ) {
    throw new TypeError('Dedicated agent tool policies must be allow or deny')
  }
  const changesProvider =
    (await storedProvider(call, agentId, row.currentVersion)) !== settings.model.provider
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
  }
  const [fence, release] = agentWriteFence(call.db, agentId)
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
      ...mcpFences,
      release,
    ])
  } catch (error) {
    if (!isConstraintError(error)) throw error
    assertNotRemoved(await agentRow(call.db, agentId))
    const replay = await replayed()
    if (replay !== undefined) return replay
    if (/mcp_commit_authorized/u.test(errorText(error)))
      throw new Error('mcp_assignment_invalid: remove or reassign the unavailable MCP selection')
    if (changesProvider) await requireProviderCredential(call.db, settings.model.provider)
    throw versionConflict(agentId, write.expected)
  }
  return applyIfDesired(write.expected + 1, settings)
}

/**
 * Write a new configuration version on top of `expectedVersion` and push it to the agent.
 *
 * @throws {@link TypeError} When the agent is unknown or the settings are invalid.
 * @throws {@link Error} Starting `version_conflict:`, when another version was written first.
 */
export function updateConfig(
  call: ManagementCall,
  agentId: string,
  request: Omit<UpdateConfigRequest, 'settings'> & { settings: unknown },
): Promise<ConfigWriteResult> {
  return writeVersion(call, agentId, {
    opId: `agent.config:${agentId}:${request.requestId}`,
    expected: request.expectedVersion,
    settings: request.settings,
    ...(request.comment === undefined ? {} : { comment: request.comment }),
  })
}

/**
 * Write the settings of `toVersion` as a new version; versions are never changed or removed.
 *
 * @throws {@link TypeError} When the agent or `toVersion` is unknown.
 * @throws {@link Error} Starting `version_conflict:`, when another version was written first.
 */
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

/**
 * The desired version of an agent.
 *
 * @throws {@link TypeError} When the agent is unknown or has no version yet.
 * @throws {@link Error} Starting `agent_unavailable:`, when the agent is deleting or deleted.
 */
export async function getConfig(call: ManagementCall, agentId: string): Promise<ConfigVersion> {
  const row = await agentRow(call.db, agentId)
  assertNotRemoved(row)
  const stored = await versionRow(call.db, agentId, row.currentVersion)
  if (stored === undefined) throw new TypeError(`Agent ${agentId} has no configuration version`)
  return configVersionOf(stored)
}

const HISTORY_PAGE = { default: 20, max: 100 }

/**
 * An agent's versions, newest first: who wrote what, and when.
 *
 * @throws {@link Error} Starting `agent_unavailable:`, when the agent is deleting or deleted.
 */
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
