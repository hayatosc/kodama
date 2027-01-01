import type { ManagementDb } from './db.ts'
import { queries } from './queries/index.ts'
import { uuidv7 } from '../../shared/uuid.ts'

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

export async function installationId(db: ManagementDb, now: number): Promise<string> {
  await insertSettingIgnore(db, 'install_id', JSON.stringify(uuidv7(now)))
  const raw = await findSettingJson(db, 'install_id')
  const value: unknown = raw === undefined ? undefined : JSON.parse(raw)
  if (typeof value !== 'string') throw new Error('Invalid installation identity')
  return value
}
