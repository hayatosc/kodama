import type { ComboboxOption } from '#shared/ui/combobox/index.js'
import type { SearchModelChoice } from '@kodama/agents/protocol'

/** Default option plus the provider's native search models. A saved id that left the catalog stays selectable. */
export function searchModelOptions(
  models: readonly SearchModelChoice[],
  current: string | null,
): ComboboxOption[] {
  const options: ComboboxOption[] = [
    { value: '', label: 'エージェントのモデル' },
    ...models.map((model) => ({ value: model.modelId, label: model.name })),
  ]
  if (current && !options.some((option) => option.value === current))
    options.push({ value: current, label: current })
  return options
}
