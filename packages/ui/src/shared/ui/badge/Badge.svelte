<script lang="ts">
  import { type WithElementRef } from '#shared/lib/utils.js'
  import { badgeVariants, type BadgeVariant } from './variants.js'
  import type { HTMLAttributes } from 'svelte/elements'

  let {
    ref = $bindable(null),
    class: className,
    variant = 'neutral',
    children,
    ...restProps
  }: WithElementRef<HTMLAttributes<HTMLSpanElement>> & {
    variant?: BadgeVariant
  } = $props()
</script>

<span
  bind:this={ref}
  data-slot="badge"
  class={badgeVariants({ variant, class: className })}
  {...restProps}
>
  {@render children?.()}
</span>
