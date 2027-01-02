import { safeFailure } from '../../shared/errors.ts'
import { runBatch } from '../../shared/reylo.ts'
import type { AgentSettings, AgentStatus, ApplyResult } from '../../protocol.ts'
import type { ManagementCall, ManagementEnv } from './call.ts'
import { parseSettings } from './config.ts'
import type { AgentRow, ManagementDb } from './db.ts'
import { activateAgentStatement, lifecycleAuditStatement } from './registry-db.ts'
import { agentRow } from './registry.ts'
import { isRemoved } from './row-state.ts'
import { syncObject } from './lifecycle.ts'
import { reportApplied } from './versions.ts'
import { readVersionSettings } from './config-read.ts'

export async function pushVersion(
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
