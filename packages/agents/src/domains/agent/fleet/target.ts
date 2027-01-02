import { managementDb } from '../../registry/db.ts'
import { createAgentModels } from '../../model-catalog/models.ts'
import { resolveAgentRef } from '../../registry/registry.ts'
import type { ManagementCall, ManagementEnv } from '../../registry/call.ts'
import type { AgentEnv } from '../../../env.ts'
import { FLEET_MUTATION_SET } from './constants.ts'

export type FleetEnv = ManagementEnv & Pick<AgentEnv, 'MEMORY_DB' | 'ARCHIVE'>

export function managementCall(env: FleetEnv): ManagementCall {
  return {
    env,
    db: managementDb(env.MANAGEMENT_DB),
    models: createAgentModels(),
    source: 'system',
    now: Date.now(),
  }
}

export function isFleetMutationTool(name: string): boolean {
  return FLEET_MUTATION_SET.has(name)
}

export async function resolveWorkingTarget(env: FleetEnv, ref: string) {
  const row = await resolveAgentRef(managementDb(env.MANAGEMENT_DB), ref)
  if (row.kind !== 'working') throw new TypeError('Target must be a working agent')
  if (row.status === 'deleting' || row.status === 'deleted') {
    throw new TypeError('Target agent is deleted')
  }
  return row
}
