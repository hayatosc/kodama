import { parseAgentId } from '../validation.ts'
import { uuidv7 } from '../lib/uuid.ts'
import type { ManagementDb } from './db.ts'
import { MAIN_AGENT_KEY, findSettingJson, insertSettingIgnore } from './settings.repository.ts'

export async function installationId(db: ManagementDb, now: number): Promise<string> {
  await insertSettingIgnore(db, 'install_id', JSON.stringify(uuidv7(now)))
  const raw = await findSettingJson(db, 'install_id')
  const value: unknown = raw === undefined ? undefined : JSON.parse(raw)
  if (typeof value !== 'string') throw new Error('Invalid installation identity')
  return value
}

export async function mainAgentId(db: ManagementDb): Promise<string | undefined> {
  const raw = await findSettingJson(db, MAIN_AGENT_KEY)
  return raw === undefined ? undefined : parseAgentId(JSON.parse(raw))
}
