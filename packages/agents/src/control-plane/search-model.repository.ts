import type { ManagementDb } from './db.ts'
import { queries } from './queries/index.ts'

export async function findProviderSearchModel(
  db: ManagementDb,
  provider: string,
): Promise<string | null> {
  const row = await queries.getProviderSearchModel.run(db, { provider })
  return row === null ? null : row.searchModel
}

export async function listProviderSearchModels(db: ManagementDb): Promise<Map<string, string>> {
  const rows = await queries.listProviderSearchModels.run(db)
  return new Map(rows.map((row) => [row.provider, row.searchModel]))
}

export async function upsertProviderSearchModel(
  db: ManagementDb,
  provider: string,
  searchModel: string,
): Promise<void> {
  await queries.insertProviderSearchModel.run(db, { provider, searchModel })
}

export async function deleteProviderSearchModel(db: ManagementDb, provider: string): Promise<void> {
  await queries.deleteProviderSearchModel.run(db, { provider })
}
