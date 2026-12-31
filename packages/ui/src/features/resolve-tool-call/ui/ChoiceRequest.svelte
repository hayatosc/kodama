<script lang="ts">
  import { Button } from '#shared/ui/button/index.js'
  import { Checkbox } from '#shared/ui/checkbox/index.js'
  import { ChoiceOption } from '#shared/ui/choice-option/index.js'
  import { Folded } from '#shared/ui/folded/index.js'
  import * as RadioGroup from '#shared/ui/radio-group/index.js'
  import { isSingleInstruction } from '../model/approval.js'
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
  const single = $derived(isSingleInstruction(prompt))
  const pickOne = $derived(prompt.pickOne === true)
  const all = $derived(selected.length === prompt.choices.length)
  async function submit(decision: 'approve' | 'deny') {
    if (busy || readOnly || !onresolve) return
    busy = true
    try {
      await onresolve({
        approvalId,
        decision,
        ...(decision === 'approve' && { selected: single ? [0] : [...selected] }),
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
  <div class="flex flex-wrap items-center justify-between gap-2">
    <div class="min-w-0 flex-1 basis-48">
      <p class="text-sm font-semibold">
        {single
          ? 'この内容を指示文に追加しますか？'
          : instructions
            ? 'どれを指示文に追加しますか？'
            : 'どれを選びますか？'}
      </p>
      {#if !single}
        <p class="text-xs text-muted-foreground">
          {instructions
            ? '選んだ項目の説明文だけを追記します。'
            : pickOne
              ? '1つ選んでください。'
              : '複数選択できます。'}
        </p>
      {/if}
    </div>
    {#if !single && !pickOne}
      <Button
        variant="ghost"
        size="sm"
        onclick={() => (selected = all ? [] : prompt.choices.map((_, i) => i))}
      >
        {all ? '選択を解除' : 'すべて選択'}
      </Button>
    {/if}
  </div>
  {#if pickOne}
    <RadioGroup.Root
      aria-label="回答の選択"
      disabled={readOnly || busy || !onresolve}
      bind:value={() => String(selected[0] ?? ''), (value) => (selected = [Number(value)])}
    >
      {#each prompt.choices as choice, i (i)}
        <ChoiceOption label={choice.label} detail={choice.detail}>
          <RadioGroup.Item class="mt-0.5" value={String(i)} />
        </ChoiceOption>
      {/each}
    </RadioGroup.Root>
  {/if}
  {#each pickOne ? [] : prompt.choices as choice, i (i)}
    {#if single}
      <div class="rounded-lg bg-muted px-3 py-2 text-sm">
        <Folded class="max-h-60 wrap-anywhere whitespace-pre-wrap">{choice.detail}</Folded>
      </div>
    {:else}
      <ChoiceOption label={choice.label} detail={choice.detail}>
        <Checkbox
          class="mt-0.5"
          checked={selected.includes(i)}
          onchange={(event) =>
            (selected = event.currentTarget.checked
              ? [...selected, i]
              : selected.filter((item) => item !== i))
          }
        />
      </ChoiceOption>
    {/if}
  {/each}
  <div class="flex flex-wrap justify-end gap-2 border-t pt-3">
    <Button variant="ghost" size="sm" onclick={() => void submit('deny')}>今回は見送る</Button>
    <Button size="sm" disabled={!single && !selected.length} onclick={() => void submit('approve')}>
      {single
        ? '追加する'
        : pickOne
          ? '回答する'
          : `${selected.length}件を${instructions ? '反映' : '回答'}`}
    </Button>
  </div>
</fieldset>
