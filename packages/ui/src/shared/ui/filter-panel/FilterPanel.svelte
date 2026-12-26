<script lang="ts">
  import ListFilter from '@lucide/svelte/icons/list-filter'
  import { cn } from '#shared/lib/utils.js'
  import { Button, ExpandButton } from '../button/index.js'
  import type { Snippet } from 'svelte'

  let {
    label = '絞り込み',
    summary,
    onreset,
    primary,
    children,
  }: {
    label?: string
    summary?: string
    onreset?: () => void
    primary: Snippet
    children: Snippet
  } = $props()

  const id = $props.id()
  let expanded = $state(false)
</script>

<div class="@container flex flex-col gap-2">
  <div class="flex flex-wrap items-center gap-2">
    <div class="min-w-0 flex-1 basis-60">{@render primary()}</div>
    <div class={cn('flex max-w-full flex-wrap items-center gap-1', !onreset && '@xl:hidden')}>
      <ExpandButton bind:expanded class="@xl:hidden" controls={id} expandLabel={label}>
        {#snippet leading()}<ListFilter class="size-4" aria-hidden="true" />{/snippet}
      </ExpandButton>
      {#if onreset}
        <Button variant="ghost" size="sm" onclick={onreset}>絞り込みを解除</Button>
      {/if}
    </div>
    {#if summary && !expanded}
      <span class="text-xs wrap-anywhere text-muted-foreground @xl:hidden">{summary}</span>
    {/if}
  </div>
  <div {id} class={cn('min-w-0', !expanded && '@max-xl:hidden')}>
    {@render children()}
  </div>
</div>
