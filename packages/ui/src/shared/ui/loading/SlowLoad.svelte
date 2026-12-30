<script lang="ts">
  import { useTimeout } from '#shared/lib/effects/index.js'
  import { Button } from '#shared/ui/button/index.js'
  import type { Snippet } from 'svelte'

  let {
    onretry,
    slowMs = 8_000,
    children,
  }: {
    onretry?: (() => unknown) | undefined
    slowMs?: number
    /** Shown until the wait becomes long. */
    children?: Snippet
  } = $props()

  let slow = $state(false)
  useTimeout(
    () => (slow = true),
    () => (slow ? null : slowMs),
  )

  function retry(): void {
    slow = false
    onretry?.()
  }
</script>

{#if slow}
  <div class="flex flex-wrap items-center gap-2 text-sm">
    <p class="text-muted-foreground">読み込みに時間がかかっています。</p>
    {#if onretry}
      <Button variant="secondary" size="sm" onclick={retry}>読み込み直す</Button>
    {/if}
  </div>
{:else}
  {@render children?.()}
{/if}
