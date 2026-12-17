import { env, exports } from 'cloudflare:workers'
import { defaultAgentSettings } from '../control-plane/config.ts'
import { managementDb } from '../control-plane/db.ts'
import { findAgentById, insertAgentStatement } from '../control-plane/registry.repository.ts'
import { insertConfigVersionStatement } from '../control-plane/versions.repository.ts'
import { uuidv7 } from '../lib/uuid.ts'
import type { AgentSettings, AgentStatus, ConfigWriteResult, SeedResult } from '../protocol.ts'
import { registerTestCredentials } from './credentials.ts'
import { updateAgentStatus } from './test-db.repository.ts'

export const management = managementDb(env.MANAGEMENT_DB)

export const agentService = () => exports.default

let seeded: Promise<SeedResult> | undefined

export function forgetSeed(): void {
  seeded = undefined
}

export function seedOnce(): Promise<SeedResult> {
  seeded ??= registerTestCredentials().then(() => agentService().seed())
  return seeded
}

export async function caller(): Promise<void> {
  await seedOnce()
}

export async function newAgentId(
  agentId: string = uuidv7(),
  version: AgentSettings | false = defaultAgentSettings(env),
): Promise<string> {
  await seedOnce()
  const now = Date.now()
  await insertAgentStatement(management, {
    agentId,
    objectName: agentId,
    kind: 'working',
    displayName: `test ${agentId.slice(0, 8)}`,
    slug: null,
    status: 'active',
    currentVersion: version ? 1 : 0,
    createdAt: now,
    updatedAt: now,
  }).run()
  if (!version) return agentId
  await insertConfigVersionStatement(management, {
    agentId,
    version: 1,
    settingsJson: JSON.stringify(version),
    schemaVersion: 1,
    source: 'system',
    comment: null,
    createdAt: now,
  }).run()
  return agentId
}

export async function desiredSettings(agentId: string): Promise<AgentSettings> {
  const row = await findAgentById(management, agentId)
  if (row === undefined || row.currentVersion === 0) return defaultAgentSettings(env)
  return (await agentService().getConfig(agentId)).settings
}

export async function updateSettings(
  agentId: string,
  change: Partial<AgentSettings>,
): Promise<ConfigWriteResult> {
  const row = await findAgentById(management, agentId)
  return agentService().updateConfig(agentId, {
    requestId: uuidv7(),
    settings: { ...(await desiredSettings(agentId)), ...change },
    expectedVersion: row?.currentVersion ?? 0,
  })
}

export async function holdStatus(agentId: string, status: AgentStatus): Promise<void> {
  await updateAgentStatus(management, { agentId, status })
  await env.AGENTS.getByName(agentId).stop()
}
