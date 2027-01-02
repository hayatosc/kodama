import { requireProviderCredential } from '../credentials/validation.ts'
import { errorText, isConstraintError } from '../../shared/errors.ts'
import { runBatch } from '../../shared/reylo.ts'
import { uuidv7 } from '../../shared/uuid.ts'
import type { AgentStatus, AgentSummary, CreateAgentRequest } from '../../protocol.ts'
import { auditByOpId, auditStatement } from './audit.ts'
import type { ManagementCall } from './call.ts'
import { defaultAgentSettings, parseSettings, SETTINGS_SCHEMA_VERSION } from './config.ts'
import type { AgentRow } from './db.ts'
import { CALLING_STATUSES } from './lifecycle-rules.ts'
import {
  insertMainAgentIfAbsentStatement,
  isMainAgent,
  mainAgentState,
  setMainAgent,
} from './main-agent.ts'
import { insertAgentStatement, providerWriteFence } from './registry-db.ts'
import { insertConfigVersionStatement } from './versions.ts'
import { agentRow, listAgentRows, resolveAgentRef, summaryOf } from './registry.ts'
import { finishProvisioning } from './config-push.ts'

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

export { configHistory, currentConfig, getConfig } from './config-read.ts'
export { finishProvisioning, pushDesired } from './config-push.ts'
export { migrateConfigMetadata, rollbackConfig, updateConfig } from './config-write.ts'
export { renameAgent, setAgentAvatar } from './naming.ts'
