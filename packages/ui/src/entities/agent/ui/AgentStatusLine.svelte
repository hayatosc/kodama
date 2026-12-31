<script lang="ts">
  import { cn } from '#shared/lib/utils.js'
  import { STATUS_WORDS, statusTextVariants, type RunState } from '../model/status.js'

  let {
    status,
    latest,
    compact = false,
  }: { status: RunState; latest: string; compact?: boolean } = $props()
  const word = $derived(STATUS_WORDS[status])
  const redundant = $derived(latest.startsWith(word))
  const isUsual = $derived(status === 'live' && latest !== '')
</script>

<span class="block truncate text-muted-foreground">
  {#if isUsual}
    {latest}
  {:else if redundant || !latest}
    <span class={statusTextVariants({ status }) || undefined}>{latest || word}</span>
  {:else}
    <span class={cn('me-1.5', statusTextVariants({ status }), compact && 'sr-only')}>{word}</span>
    {latest}
  {/if}
</span>
