<script lang="ts">
  import { useTimeout } from '#shared/lib/effects/index.js'
  import { Button } from '#shared/ui/button/index.js'
  import { Skeleton } from '#shared/ui/skeleton/index.js'

  let {
    label = '会話を読み込んでいます',
    onretry,
    slowMs = 8_000,
  }: { label?: string; onretry?: (() => void) | undefined; slowMs?: number } = $props()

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

<div role="status" class="flex flex-col gap-3">
  <span class="sr-only">{label}</span>
  <Skeleton class="ms-auto h-10 w-2/5 rounded-3xl" />
  <Skeleton class="h-16 w-3/5 max-w-message rounded-2xl" />
  {#if slow}
    <div class="flex flex-col items-center gap-2 pt-2 text-center text-sm">
      <p class="text-muted-foreground">読み込みに時間がかかっています。</p>
      {#if onretry}
        <Button variant="secondary" size="sm" onclick={retry}>読み込み直す</Button>
      {/if}
    </div>
  {:else}
    <Skeleton class="ms-auto h-10 w-1/3 rounded-3xl" />
  {/if}
</div>
