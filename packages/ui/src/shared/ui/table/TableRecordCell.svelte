<script lang="ts">
  import { cn } from '#shared/lib/utils.js'
  import Cell from './TableCell.svelte'
  import type { Snippet } from 'svelte'

  let {
    kind = 'field',
    label,
    colspan,
    blank = false,
    class: className,
    children,
  }: {
    kind?: 'title' | 'status' | 'field' | 'actions' | 'metric' | 'full'
    label?: string
    colspan?: number
    /** Whether a stacked record leaves the field out. */
    blank?: boolean
    class?: string
    children: Snippet
  } = $props()
</script>

<Cell
  {colspan}
  class={cn(
    'px-2 wrap-anywhere @max-2xl:min-w-0 @max-2xl:border-0 @max-2xl:p-0',
    kind === 'title' && '@max-2xl:col-start-1 @max-2xl:row-start-1 @max-2xl:font-semibold',
    kind === 'status' &&
      '@max-2xl:col-start-2 @max-2xl:row-start-1 @max-2xl:justify-self-end @max-2xl:text-end',
    kind === 'field' && '@max-2xl:col-span-full @max-2xl:text-start',
    kind === 'field' &&
      label &&
      '@max-2xl:grid @max-2xl:grid-cols-[5rem_minmax(0,1fr)] @max-2xl:items-baseline @max-2xl:gap-2',
    kind === 'actions' &&
      'text-end @max-2xl:col-span-full @max-2xl:mt-1 @max-2xl:text-start @max-2xl:empty:hidden',
    kind === 'metric' &&
      'text-end wrap-normal break-keep tabular-nums @max-2xl:flex @max-2xl:flex-col @max-2xl:self-start @max-2xl:text-start',
    kind === 'full' && '@max-2xl:col-span-full',
    blank && '@max-2xl:hidden',
    className,
  )}
>
  {#if label}
    <span
      aria-hidden="true"
      class="hidden text-xs font-normal text-muted-foreground @max-2xl:block"
    >
      {label}
    </span>
    <div class="min-w-0">{@render children()}</div>
  {:else}
    {@render children()}
  {/if}
</Cell>
