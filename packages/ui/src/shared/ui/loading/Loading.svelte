<script lang="ts">
  import { cn } from '#shared/lib/utils.js'
  import { Skeleton } from '#shared/ui/skeleton/index.js'
  import SlowLoad from './SlowLoad.svelte'

  let {
    label,
    onretry,
    slowMs,
    class: className,
  }: {
    label: string
    onretry?: (() => unknown) | undefined
    slowMs?: number
    class?: string
  } = $props()
</script>

<div role="status" class={cn('flex w-full flex-col gap-3 py-2', className)}>
  <span class="sr-only">{label}</span>
  {#each ['w-3/5', 'w-4/5', 'w-2/5'] as width (width)}
    <Skeleton class={cn('h-5', width)} />
  {/each}
  <SlowLoad {onretry} {slowMs} />
</div>
