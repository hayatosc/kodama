import { exports } from 'cloudflare:workers'
import { beforeAll, expect, it } from 'vite-plus/test'
import { piBuiltinModels } from '../model-catalog/models.ts'
import {
  deleteProviderSearchModel,
  findProviderSearchModel,
  upsertProviderSearchModel,
} from './web-search.ts'
import { setProviderSearchModel } from './web-search.ts'
import { searchModelsByProvider } from '../model-catalog/search-models.ts'
import { management, seedOnce } from '../../testing/management.ts'
import { nativeSearchProviders, searchRoute } from '../model-catalog/web-search.ts'

beforeAll(seedOnce)

const provider = 'openai'

function catalogModel() {
  const model = piBuiltinModels()
    .getModels(provider)
    .find((candidate) => searchRoute(candidate))
  if (!model) throw new Error(`${provider} has no native search model`)
  return model
}

it('saves, reads, and clears a catalog search model', async () => {
  const model = catalogModel()
  await deleteProviderSearchModel(management, provider)
  expect(await findProviderSearchModel(management, provider)).toBeNull()
  expect(await exports.default.setProviderSearchModel({ provider, searchModel: model.id })).toEqual(
    {
      provider,
      searchModel: model.id,
    },
  )
  expect(await findProviderSearchModel(management, provider)).toBe(model.id)
  const catalog = await exports.default.providerCatalog()
  const entry = catalog.providers.find((item) => item.id === provider)
  expect(entry?.searchModel).toBe(model.id)
  expect(entry?.searchModels?.some((choice) => choice.modelId === model.id)).toBe(true)
  expect(await exports.default.setProviderSearchModel({ provider, searchModel: null })).toEqual({
    provider,
    searchModel: null,
  })
  expect(await findProviderSearchModel(management, provider)).toBeNull()
  expect(
    (await exports.default.providerCatalog()).providers.find((item) => item.id === provider)
      ?.searchModel,
  ).toBeNull()
})

it('lists search models only for providers with a native route', async () => {
  const expected = searchModelsByProvider()
  const catalog = await exports.default.providerCatalog()
  for (const id of nativeSearchProviders()) {
    expect(catalog.providers.find((entry) => entry.id === id)?.searchModels).toEqual(
      expected.get(id),
    )
  }
  expect(catalog.providers.find((entry) => entry.id === 'groq')?.searchModels).toBeUndefined()
})

it('rejects an unknown model, a non-search route, and a provider without one', async () => {
  const model = catalogModel()
  await expect(
    Promise.resolve(
      exports.default.setProviderSearchModel({ provider, searchModel: 'not-in-catalog' }),
    ),
  ).rejects.toThrow('search_model_unknown')
  await expect(
    setProviderSearchModel(
      management,
      { provider, searchModel: model.id },
      {
        getModel: () => ({ ...model, api: 'other-api', baseUrl: 'https://example.invalid' }),
      },
    ),
  ).rejects.toThrow('search_model_unknown')
  await expect(
    Promise.resolve(
      exports.default.setProviderSearchModel({ provider: 'groq', searchModel: null }),
    ),
  ).rejects.toThrow('search_model_unsupported')
  expect(await findProviderSearchModel(management, provider)).toBeNull()
  await upsertProviderSearchModel(management, provider, 'retired-from-catalog')
  expect(await findProviderSearchModel(management, provider)).toBe('retired-from-catalog')
  await deleteProviderSearchModel(management, provider)
})
