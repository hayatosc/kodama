import { expect, it } from 'vite-plus/test'
import { searchModelOptions } from './search-model.ts'

const models = [
  { modelId: 'fast', name: 'Fast' },
  { modelId: 'small', name: 'Small' },
]

it('offers the agent model and the provider catalog', () => {
  expect(searchModelOptions(models, null)).toEqual([
    { value: '', label: 'エージェントのモデル' },
    { value: 'fast', label: 'Fast' },
    { value: 'small', label: 'Small' },
  ])
})

it('keeps a saved id that is no longer in the catalog', () => {
  expect(searchModelOptions(models, 'retired').at(-1)).toEqual({
    value: 'retired',
    label: 'retired',
  })
  expect(searchModelOptions(models, 'fast').some((option) => option.value === 'retired')).toBe(
    false,
  )
})
