<script lang="ts">
  import { cn } from '#shared/lib/utils.js'
  import { setFieldState } from '../field/context.js'
  import { settingsRow } from './row.js'
  import type { Snippet } from 'svelte'

  let {
    label,
    hint,
    class: className,
    children,
  }: {
    label: string
    hint?: string
    class?: string
    children: Snippet
  } = $props()

  const id = $props.id()

  setFieldState({
    id,
    invalid: false,
    get described() {
      return hint !== undefined
    },
    set described(_) {},
    erred: false,
  })
</script>

<div data-slot="settings-row" class={cn(settingsRow, className)}>
  <span class="flex max-w-full shrink-0 flex-col py-2 wrap-anywhere">
    <label for={`${id}-control`}>{label}</label>
    {#if hint}
      <span id={`${id}-description`} class="text-xs text-muted-foreground">{hint}</span>
    {/if}
  </span>
  {@render children()}
</div>
