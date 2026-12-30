<script lang="ts">
  import { SlowLoad } from '#shared/ui/loading/index.js'
  import { Skeleton } from '#shared/ui/skeleton/index.js'

  let {
    label = '会話を読み込んでいます',
    onretry,
    slowMs = 8_000,
  }: { label?: string; onretry?: (() => void) | undefined; slowMs?: number } = $props()
</script>

<div role="status" class="flex flex-col gap-3">
  <span class="sr-only">{label}</span>
  <Skeleton class="ms-auto h-10 w-2/5 rounded-3xl" />
  <Skeleton class="h-16 w-3/5 max-w-message rounded-2xl" />
  <SlowLoad {onretry} {slowMs}><Skeleton class="ms-auto h-10 w-1/3 rounded-3xl" /></SlowLoad>
</div>
