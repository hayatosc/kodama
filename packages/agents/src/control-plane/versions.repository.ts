import { prepareQuery } from '../lib/reylo.ts'
import { parseVersionRow } from './db.ts'
import type { ManagementDb, VersionRow } from './db.ts'
import { queries } from './queries/index.ts'

export interface InsertConfigVersionParams {
  agentId: string
  version: number
  settingsJson: string
  schemaVersion: number
  source: 'operator' | 'system'
  comment: string | null
  createdAt: number
}

export function insertConfigVersionStatement(
  db: ManagementDb,
  params: InsertConfigVersionParams,
): D1PreparedStatement {
  return prepareQuery(db, queries.insertConfigVersion, params)
}

export async function findConfigVersion(
  db: ManagementDb,
  agentId: string,
  version: number,
): Promise<VersionRow | undefined> {
  const row = await queries.getConfigVersion.run(db, { agentId, version })
  return row === null ? undefined : parseVersionRow(row)
}

export async function listConfigVersionRows(
  db: ManagementDb,
  agentId: string,
  page: { before?: number; limit: number },
): Promise<VersionRow[]> {
  const rows = await queries.listConfigVersions.run(db, {
    agentId,
    before: page.before ?? null,
    limit: page.limit,
  })
  return rows.map(parseVersionRow)
}
