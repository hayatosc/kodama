<script lang="ts">
  import { cn, type WithElementRef } from '#shared/lib/utils.js'
  import type { HTMLAttributes } from 'svelte/elements'

  let {
    ref = $bindable(null),
    class: className,
    children,
    ...restProps
  }: WithElementRef<HTMLAttributes<HTMLElement>> = $props()
</script>

<article
  bind:this={ref}
  data-slot="card"
  class={cn('@container flex flex-col gap-4 rounded-xl border bg-card p-5', className)}
  {...restProps}
>
  {@render children?.()}
</article>
