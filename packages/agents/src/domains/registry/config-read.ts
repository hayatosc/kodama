import * as v from 'valibot'
import type { ConfigVersion } from '../../protocol.ts'
import type { ManagementCall } from './call.ts'
import { parseStoredSettings } from './config.ts'
import type { ManagementDb, VersionRow } from './db.ts'
import { agentRow } from './registry.ts'
import { assertNotRemoved } from './row-state.ts'
import { versionRow, versionRows } from './versions.ts'

export function configVersionOf(row: VersionRow): ConfigVersion {
  return {
    version: row.version,
    settings: parseStoredSettings(JSON.parse(row.settingsJson)),
    source: row.source,
    ...(row.comment === null ? {} : { comment: row.comment }),
    createdAt: row.createdAt,
  }
}

export async function readVersionSettings(
  db: ManagementDb,
  agentId: string,
  version: number,
): Promise<unknown> {
  const row = await versionRow(db, agentId, version)
  if (row === undefined) throw new TypeError(`Unknown version ${version} of agent ${agentId}`)
  return JSON.parse(row.settingsJson)
}

export const PreviousConfigSchema = v.object({
  model: v.object({ provider: v.string() }),
  memoryPolicy: v.optional(v.object({ extract: v.boolean() })),
})

export async function previousConfig(call: ManagementCall, agentId: string, version: number) {
  return v.parse(PreviousConfigSchema, await readVersionSettings(call.db, agentId, version))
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
