import { safeFailure } from '../../lib/errors.ts'
import type { AgentStatus } from '../../protocol.ts'
import { MEMORY_AGENT_ID } from '../../memory/jobs.ts'
import { moveConsistencyCursor, readConsistencyCursors } from '../consistency.repository.ts'
import { inheritedReadAsks } from '../versions.repository.ts'
import { reconcileMemoryPreset } from './seed.service.ts'
import {
  listAgentsAfterCursor,
  listAgentsForReconcile,
  listAgentsForReconcileWrap,
} from '../registry.repository.ts'
import { findSettingJson, upsertSetting } from '../settings.repository.ts'
import {
  finishProvisioning,
  getConfig,
  migrateConfigMetadata,
  pushDesired,
} from './agents.service.ts'
import type { ManagementCall } from './agents.service.ts'
import { completePause, syncObject } from './lifecycle.service.ts'

const RECONCILE_BATCH = 100

export async function reconcileStoredSettings(call: ManagementCall) {
  const key = 'settings_migration_cursor'
  const cursor = (await readConsistencyCursors(call.db)).get(key)
  const limit = 20
  const rows = await listAgentsAfterCursor(call.db, cursor ?? '', limit)
  for (const row of rows) {
    if (row.status !== 'active' && row.status !== 'paused') continue
    try {
      if (row.agentId === MEMORY_AGENT_ID) {
        await reconcileMemoryPreset(call, row.displayName)
        continue
      }
      if (row.kind !== 'working') continue
      const inherited = await inheritedReadAsks(call.db, row.agentId, row.currentVersion)
      if (!inherited.size) continue
      const { settings, version } = await getConfig(call, row.agentId)
      if (version !== row.currentVersion) continue
      const toolPolicy = { ...settings.toolPolicy }
      for (const tool of settings.mcp ?? []) {
        if (
          tool.readOnly !== false &&
          inherited.has(tool.modelName) &&
          toolPolicy[tool.modelName] === 'ask'
        )
          delete toolPolicy[tool.modelName]
      }
      await migrateConfigMetadata({ ...call, source: 'system' }, row.agentId, {
        requestId: `migrate:inherited-read-asks:v${version}`,
        expectedVersion: version,
        settings: { ...settings, toolPolicy },
        comment: 'Remove inherited MCP read confirmations',
      })
    } catch (error) {
      console.error(`Migrating settings for agent ${row.agentId} failed`, safeFailure(error))
    }
  }
  const next = rows.length === limit ? rows.at(-1)?.agentId : undefined
  await moveConsistencyCursor(call.db, key, cursor, next)
}

interface ReconcileResult {
  pushed: number
  behind: number
}

async function readCursor(call: ManagementCall): Promise<string> {
  const raw = await findSettingJson(call.db, 'reconcile_cursor')
  return raw === undefined ? '' : String(JSON.parse(raw))
}

async function writeCursor(call: ManagementCall, agentId: string): Promise<void> {
  await upsertSetting(call.db, 'reconcile_cursor', JSON.stringify(agentId))
}

async function nextBatch(call: ManagementCall, cursor: string) {
  const after = await listAgentsForReconcile(call.db, cursor, RECONCILE_BATCH)
  if (after.length === RECONCILE_BATCH || cursor === '') return after
  const wrapped = await listAgentsForReconcileWrap(call.db, cursor, RECONCILE_BATCH - after.length)
  return [...after, ...wrapped]
}

const SYNCED_STATUSES: readonly AgentStatus[] = ['active', 'paused', 'archived']

/**
 * Push desired versions that are not applied, finish provisioning, finish pauses left in
 * `pausing`, and sync objects that have not confirmed their state. One agent's failure is logged
 * and does not stop the others.
 */
export async function reconcileAgents(
  call: ManagementCall,
  onActivated?: (agentId: string) => Promise<void>,
): Promise<ReconcileResult> {
  const rows = await nextBatch(call, await readCursor(call))
  let behind = 0
  for (const row of rows) {
    try {
      if (row.status === 'pausing') await completePause(call, row.agentId)
      if (row.kind === 'working' && SYNCED_STATUSES.includes(row.status))
        await syncObject(call, row.agentId)
      let after: number
      if (row.status === 'provisioning') {
        const finished = await finishProvisioning(call, row.agentId)
        after = finished.appliedVersion
        if (finished.status === 'active' && onActivated) {
          try {
            await onActivated(row.agentId)
          } catch {
            // Delayed MCP sync is best-effort and never marks an activated agent behind.
          }
        }
      } else {
        after = (await pushDesired(call, row.agentId)).appliedVersion
        if (row.kind === 'working' && row.status === 'active' && onActivated) {
          try {
            await onActivated(row.agentId)
          } catch {
            // Best-effort MCP sync on active rows retries missed activation sync without marking behind.
          }
        }
      }
      if (after < row.currentVersion) behind++
    } catch (error) {
      behind++
      console.error(`Reconciling agent ${row.agentId} failed`, safeFailure(error))
    }
  }
  const last = rows.at(-1)
  if (last !== undefined) await writeCursor(call, last.agentId)
  return { pushed: rows.length, behind }
}
