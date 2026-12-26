<script lang="ts">
  import ChevronRight from '@lucide/svelte/icons/chevron-right'
  import { cn } from '#shared/lib/utils.js'
  import ProviderIcon from './ProviderIcon.svelte'
  import type { Snippet } from 'svelte'

  let {
    name,
    provider,
    status,
    children,
    actions,
    onopen,
  }: {
    name: string
    provider: string
    status?: Snippet
    children: Snippet
    actions?: Snippet
    onopen?: () => void
  } = $props()
</script>

<div
  class={cn(
    'relative grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 rounded-lg border bg-card p-3',
    !actions && 'grid-cols-[auto_minmax(0,1fr)]',
    (onopen || actions) && 'h-full',
    onopen && 'pe-10 transition-colors hover:bg-accent',
    actions && '@max-3xs:grid-cols-[auto_1fr]',
  )}
>
  <ProviderIcon {provider} class="bg-muted" />
  <div class="flex min-w-0 flex-col gap-1 wrap-anywhere">
    <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
      {#if onopen || actions}
        <h3 class="text-sm font-semibold">{name}</h3>
      {:else}
        <h2 class="type-lg font-semibold">{name}</h2>
      {/if}
      {@render status?.()}
    </div>
    {@render children()}
  </div>
  {#if onopen}
    <button
      type="button"
      class="absolute inset-0 flex items-center justify-end rounded-lg pe-3 text-muted-foreground"
      aria-label={`${name} の設定`}
      onclick={onopen}
    >
      <ChevronRight class="size-4" aria-hidden="true" />
    </button>
  {:else if actions}
    <div
      class="flex flex-col items-end gap-1.5 @max-3xs:col-start-2 @max-3xs:flex-row @max-3xs:flex-wrap @max-3xs:items-center"
    >
      {@render actions()}
    </div>
  {/if}
</div>
