import * as v from 'valibot'
import { requireProviderCredential } from '../credentials/validation.ts'
import { resumeMemberWorkspaceExtraction } from './workspace-extraction.ts'
import { errorText, isConstraintError, safeFailure } from '../../shared/errors.ts'
import { runBatch } from '../../shared/reylo.ts'
import { stableArgsJson } from '../../shared/stable-args-json.ts'
import { uuidv7 } from '../../shared/uuid.ts'
import type {
  AgentSettings,
  ConfigWriteResult,
  RollbackConfigRequest,
  UpdateConfigRequest,
} from '../../protocol.ts'
import { VersionSchema } from '../../protocol/validation/common.ts'
import { auditByOpId } from './audit.ts'
import type { ManagementCall } from './call.ts'
import { parseSettings, parseStoredSettings } from './config.ts'
import {
  agentWriteFence,
  commitMcpFenceAgentAssignmentStatement,
  providerWriteFence,
} from './registry-db.ts'
import { agentRow } from './registry.ts'
import { assertNotRemoved, isRemoved } from './row-state.ts'
import { pushVersion } from './config-push.ts'
import { previousConfig, readVersionSettings, type PreviousConfigSchema } from './config-read.ts'
import { renameStatements } from './naming.ts'
import { writeVersionStatements } from './versions.ts'

interface ConfigRename {
  expectedDisplayName: string
  displayName: string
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
