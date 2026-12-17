<script lang="ts">
  import { type WithElementRef } from '#shared/lib/utils.js'
  import { calloutVariants, type CalloutVariant } from './variants.js'
  import type { HTMLAttributes } from 'svelte/elements'

  let {
    ref = $bindable(null),
    class: className,
    variant = 'neutral',
    children,
    ...restProps
  }: WithElementRef<HTMLAttributes<HTMLDivElement>> & { variant?: CalloutVariant } = $props()
</script>

<div
  bind:this={ref}
  data-slot="callout"
  class={calloutVariants({ variant, class: className })}
  {...restProps}
>
  {@render children?.()}
</div>
