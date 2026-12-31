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

<section
  bind:this={ref}
  data-slot="section"
  class={cn('@container flex flex-col gap-4', className)}
  {...restProps}
>
  {@render children?.()}
</section>
