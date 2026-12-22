import { prepareQuery } from '../lib/reylo.ts'
import type { ManagementDb } from './db.ts'
import { queries } from './queries/index.ts'

export async function findSettingJson(db: ManagementDb, key: string): Promise<string | undefined> {
  const row = await queries.getSetting.run(db, { key })
  return row === null ? undefined : row.valueJson
}

export async function insertSettingIgnore(
  db: ManagementDb,
  key: string,
  valueJson: string,
): Promise<void> {
  await queries.insertSettingIgnore.run(db, { key, valueJson })
}

export async function upsertSetting(
  db: ManagementDb,
  key: string,
  valueJson: string,
): Promise<void> {
  await queries.insertSettingUpsert.run(db, { key, valueJson })
}

export const MAIN_AGENT_KEY = 'main_agent_id'

export function setMainAgentStatement(db: ManagementDb, agentId: string): D1PreparedStatement {
  return prepareQuery(db, queries.insertSettingUpsert, {
    key: MAIN_AGENT_KEY,
    valueJson: JSON.stringify(agentId),
  })
}

export function replaceDeletedMainAgentStatement(
  db: ManagementDb,
  agentId: string,
): D1PreparedStatement {
  return prepareQuery(db, queries.updateMainAgentAfterDelete, { key: MAIN_AGENT_KEY, agentId })
}
