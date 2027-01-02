import type { Models } from '@earendil-works/pi-ai'
import { piBuiltinModels } from './models.ts'
import { nativeSearchProviders, searchRoute } from './web-search.ts'
import type { SearchModelChoice } from '../../protocol.ts'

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

export function requireSearchModel(
  models: SearchModelLookup,
  provider: string,
  modelId: string,
): void {
  if (!nativeSearchProviders().includes(provider)) throw new Error('search_model_unsupported')
  const candidate = models.getModel(provider, modelId)
  if (!candidate || candidate.id !== modelId || !searchRoute(candidate))
    throw new Error('search_model_unknown')
}
