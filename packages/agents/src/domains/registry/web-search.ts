import * as v from 'valibot'
import type { Models } from '@earendil-works/pi-ai'
import { piBuiltinModels } from './models.ts'
import type { ManagementDb } from './db.ts'
import { nativeSearchProviders, searchRoute } from '../capabilities/web/search.ts'
import type { ProviderSearchSetting, SearchModelChoice } from '../../protocol.ts'
import { parseInput, ProviderIdSchema } from '../../validation.ts'
import { queries } from './queries/index.ts'

const requestSchema = v.strictObject({
  provider: ProviderIdSchema,
  searchModel: v.nullable(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(256))),
})

export interface SearchModelLookup {
  getModel(
    provider: string,
    id: string,
  ): { provider: string; api: string; id: string; baseUrl: string } | undefined
}

/** Native web_search models for each provider that has a route, from Pi's builtin catalog. */
export function searchModelsByProvider(
  models: Models = piBuiltinModels(),
): Map<string, SearchModelChoice[]> {
  const grouped = new Map<string, SearchModelChoice[]>(
    nativeSearchProviders().map((provider) => [provider, []]),
  )
  for (const model of models.getModels()) {
    const choices = grouped.get(model.provider)
    if (!choices || !searchRoute(model)) continue
    choices.push({ modelId: model.id, name: model.name })
  }
  for (const choices of grouped.values())
    choices.sort((a, b) => a.name.localeCompare(b.name) || a.modelId.localeCompare(b.modelId))
  return grouped
}

function requireSearchModel(models: SearchModelLookup, provider: string, modelId: string): void {
  if (!nativeSearchProviders().includes(provider)) throw new Error('search_model_unsupported')
  const candidate = models.getModel(provider, modelId)
  if (!candidate || candidate.id !== modelId || !searchRoute(candidate))
    throw new Error('search_model_unknown')
}

/** Save or clear one provider's native web_search model. */
export async function setProviderSearchModel(
  db: ManagementDb,
  request: unknown,
  models: SearchModelLookup = piBuiltinModels(),
): Promise<ProviderSearchSetting> {
  const input = parseInput(requestSchema, request)
  if (!nativeSearchProviders().includes(input.provider)) throw new Error('search_model_unsupported')
  if (input.searchModel === null) {
    await deleteProviderSearchModel(db, input.provider)
    return { provider: input.provider, searchModel: null }
  }
  requireSearchModel(models, input.provider, input.searchModel)
  await upsertProviderSearchModel(db, input.provider, input.searchModel)
  return {
    provider: input.provider,
    searchModel: await findProviderSearchModel(db, input.provider),
  }
}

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
