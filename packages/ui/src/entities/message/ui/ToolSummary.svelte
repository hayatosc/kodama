<script lang="ts">
  import ChevronRight from '@lucide/svelte/icons/chevron-right'
  import { cn } from '#shared/lib/utils.js'
  import type { ToolCallState } from '../model/message.js'

  let {
    name,
    summary,
    state,
    note,
  }: {
    name: string
    summary?: string | undefined
    state: ToolCallState
    note?: string | undefined
  } = $props()
</script>

<summary
  class={cn(
    'flex h-9 items-center gap-2 rounded-lg contain-inline-size pointer-coarse:min-h-11 [[open]>&]:h-auto [[open]>&]:min-h-9',
    'text-muted-foreground transition-colors hover:bg-accent hover:text-foreground',
    '@max-md/tool:grid @max-md/tool:h-auto @max-md/tool:min-h-10 @max-md/tool:grid-cols-[1rem_minmax(0,1fr)_auto] @max-md/tool:gap-y-0 @max-md/tool:py-1',
  )}
>
  {#if state === 'running'}
    <span
      class="mx-1 size-2 shrink-0 rounded-full bg-running motion-safe:animate-running"
      aria-hidden="true"
    ></span>
  {:else}
    <ChevronRight
      class={cn(
        'size-4 shrink-0 [[open]>summary>&]:rotate-90',
        'motion-safe:transition-transform motion-safe:duration-150',
      )}
      aria-hidden="true"
    />
  {/if}
  <span
    class={cn(
      'min-w-0 truncate font-semibold text-foreground',
      state === 'error' && 'text-destructive',
    )}
  >
    {name}
  </span>
  {#if state === 'running'}
    <span class="sr-only">実行中</span>
  {:else if state === 'error'}
    <span class="sr-only">失敗</span>
  {/if}
  {#if summary}
    <span
      class={cn(
        'min-w-0 flex-1 basis-0 truncate [[open]>summary>&]:wrap-anywhere [[open]>summary>&]:whitespace-normal',
        '@max-md/tool:col-span-2 @max-md/tool:col-start-2 @max-md/tool:row-start-2 @max-md/tool:text-sm',
      )}
      title={summary}
    >
      {summary}
    </span>
  {/if}
  {#if note}
    <span
      class={cn(
        'ms-auto shrink-0 font-mono text-xs tabular-nums @max-md/tool:col-start-3 @max-md/tool:row-start-1',
        state === 'error' && 'text-destructive',
      )}
    >
      {note}
    </span>
  {/if}
</summary>
