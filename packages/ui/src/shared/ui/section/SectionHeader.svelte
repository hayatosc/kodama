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

<header
  bind:this={ref}
  data-slot="section-header"
  class={cn('grid gap-1', className)}
  {...restProps}
>
  {@render children?.()}
</header>
