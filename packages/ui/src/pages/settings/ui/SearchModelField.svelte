<script lang="ts">
  import { answerWithin } from '#shared/api/answer-within.js'
  import { toastFailure } from '#shared/lib/toast-failure.js'
  import { Combobox } from '#shared/ui/combobox/index.js'
  import * as Field from '#shared/ui/field/index.js'
  import { toast } from '#shared/ui/toast/index.js'
  import { setProviderSearchModel } from '../api/settings.remote.js'
  import { searchModelOptions } from '../model/search-model.js'
  import type { SearchModelChoice } from '@kodama/agents/protocol'

  let {
    provider,
    models,
    current,
  }: {
    provider: string
    models: readonly SearchModelChoice[]
    current: string | null
  } = $props()

  let override = $state<string | null>(null)
  let saving = $state(false)
  const value = $derived(override ?? current ?? '')
  const options = $derived(searchModelOptions(models, current))

  async function save(next: string): Promise<void> {
    if (saving || next === (current ?? '')) return
    const previous = override
    override = next
    saving = true
    try {
      await answerWithin(
        setProviderSearchModel({ provider, searchModel: next === '' ? null : next }),
      )
      toast('検索用モデルを保存しました', { variant: 'success' })
    } catch (error) {
      override = previous
      toastFailure(
        {
          refused: '検索用モデルを保存できませんでした',
          unknown: '検索用モデルを保存できたか分かりません',
        },
        error,
      )
    } finally {
      saving = false
    }
  }
</script>

<Field.Root class="w-fit max-w-full">
  <Field.Label>検索用モデル</Field.Label>
  <Combobox
    label="検索用モデル"
    {options}
    {value}
    disabled={saving}
    onchange={(next) => void save(next)}
  />
</Field.Root>
