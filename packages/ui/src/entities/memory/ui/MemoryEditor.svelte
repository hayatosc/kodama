<script lang="ts">
  import { cn } from '#shared/lib/utils.js'
  import { lengthIssue } from '#shared/lib/validation.js'
  import { Button } from '#shared/ui/button/index.js'
  import { Textarea } from '#shared/ui/textarea/index.js'
  import type { Snippet } from 'svelte'

  const CONTENT_LIMIT = 2_000

  let {
    id,
    content = $bindable(),
    expected,
    current,
    saving,
    disabled = false,
    onsave,
    oncancel,
    children,
  }: {
    id: string
    content: string
    expected: string
    current: string
    saving: boolean
    disabled?: boolean
    onsave: (content: string) => void
    oncancel: () => void
    children?: Snippet
  } = $props()

  const trimmed = $derived(content.trim())
  const tooLong = $derived(lengthIssue(trimmed, CONTENT_LIMIT))
  const changed = $derived(!saving && current !== expected && current !== trimmed)
  const blocked = $derived(saving || disabled || tooLong !== undefined || trimmed === '')
</script>

<form
  class="flex flex-col gap-2"
  onsubmit={(event) => {
    event.preventDefault()
    if (!blocked) onsave(trimmed)
  }}
>
  <Textarea
    {id}
    aria-label="記憶の内容"
    aria-invalid={tooLong !== undefined}
    aria-describedby={tooLong ? `${id}-too-long` : undefined}
    required
    readonly={saving}
    bind:value={content}
    onkeydown={(event) => {
      if (event.isComposing) return
      if (event.key === 'Escape' && !saving) {
        event.preventDefault()
        event.stopPropagation()
        oncancel()
      }
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault()
        event.currentTarget.form?.requestSubmit()
      }
    }}
  />
  {#if tooLong}
    <p id={`${id}-too-long`} class="text-xs text-destructive">{tooLong}</p>
  {/if}
  <div role="status" class={cn('text-xs text-muted-foreground', !changed && 'sr-only')}>
    {#if changed}
      <p>編集中に、この記憶が別の場所で変わりました。現在の内容：</p>
      <p class="mt-1 whitespace-pre-wrap text-foreground">{current}</p>
    {/if}
  </div>
  {@render children?.()}
  <div class="flex justify-end gap-2">
    <Button size="sm" variant="secondary" disabled={saving} onclick={oncancel}>キャンセル</Button>
    <Button size="sm" type="submit" disabled={blocked}>{changed ? '上書き保存' : '保存'}</Button>
  </div>
</form>
