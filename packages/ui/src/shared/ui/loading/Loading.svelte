<script lang="ts">
  import { cn } from '#shared/lib/utils.js'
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

<div role="status" class={cn('text-sm text-muted-foreground', className)}>
  <SlowLoad {onretry} {slowMs}>{label}</SlowLoad>
</div>
