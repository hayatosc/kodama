<script lang="ts">
  import { cn } from '#shared/lib/utils.js'
  import Row from './TableRow.svelte'
  import type { Snippet } from 'svelte'

  let { metrics = false, children }: { metrics?: boolean; children: Snippet } = $props()
</script>

<Row
  class={cn(
    '@max-2xl:grid @max-2xl:items-center @max-2xl:gap-x-3 @max-2xl:gap-y-1.5 @max-2xl:rounded-xl @max-2xl:border @max-2xl:p-3 @max-2xl:hover:bg-transparent',
    metrics
      ? '@max-2xl:grid-cols-2 @md:@max-2xl:grid-cols-3'
      : '@max-2xl:grid-cols-[minmax(0,1fr)_fit-content(45%)]',
  )}
>
  {@render children()}
</Row>
