<script lang="ts">
  import { Button } from '#shared/ui/button/index.js'
  import { Checkbox } from '#shared/ui/checkbox/index.js'
  import type { ChoicePrompt, ResolveDeferredCallRequest } from '@kodama/agents/protocol'

  let {
    prompt,
    approvalId,
    readOnly,
    onresolve,
  }: {
    prompt: ChoicePrompt
    approvalId: string
    readOnly: boolean
    onresolve?: (request: ResolveDeferredCallRequest) => void | Promise<void>
  } = $props()
  let selected = $state<number[]>([])
  let busy = $state(false)
  const instructions = $derived(prompt.kind === 'instructions')
  const all = $derived(selected.length === prompt.choices.length)
  async function submit(decision: 'approve' | 'deny') {
    if (busy || readOnly || !onresolve) return
    busy = true
    try {
      await onresolve({
        approvalId,
        decision,
        ...(decision === 'approve' && { selected: [...selected] }),
      })
    } finally {
      busy = false
    }
  }
</script>

<fieldset
  data-slot="choice-request"
  disabled={readOnly || busy || !onresolve}
  class="flex w-full max-w-message min-w-0 flex-col gap-2 rounded-2xl border bg-card p-4 shadow-sm"
>
  <legend class="sr-only">{instructions ? '指示文に追加する内容' : '回答の選択'}</legend>
  <div class="flex items-center justify-between gap-2">
    <div>
      <p class="text-sm font-semibold">
        {instructions ? 'どれを指示文に追加しますか？' : 'どれを選びますか？'}
      </p>
      <p class="text-xs text-muted-foreground">
        {instructions ? '選んだ項目の説明文だけを追記します。' : '複数選択できます。'}
      </p>
    </div>
    <Button
      variant="ghost"
      size="sm"
      onclick={() => (selected = all ? [] : prompt.choices.map((_, i) => i))}
    >
      {all ? '選択を解除' : 'すべて選択'}
    </Button>
  </div>
  {#each prompt.choices as choice, i (i)}
    <label
      class="flex cursor-pointer items-start gap-3 rounded-lg p-2 text-sm hover:bg-muted has-checked:bg-muted"
    >
      <Checkbox
        class="mt-0.5"
        checked={selected.includes(i)}
        onchange={(event) =>
          (selected = event.currentTarget.checked
            ? [...selected, i]
            : selected.filter((item) => item !== i))
        }
      />
      <span class="min-w-0 wrap-anywhere">
        <strong>{choice.label}</strong><span
          class="block whitespace-pre-wrap text-muted-foreground"
        >
          {choice.detail}
        </span>
      </span>
    </label>
  {/each}
  <div class="flex flex-wrap justify-end gap-2 border-t pt-3">
    <Button variant="ghost" size="sm" onclick={() => void submit('deny')}>今回は見送る</Button>
    <Button size="sm" disabled={!selected.length} onclick={() => void submit('approve')}>
      {selected.length}件を{instructions ? '反映' : '回答'}
    </Button>
  </div>
</fieldset>
