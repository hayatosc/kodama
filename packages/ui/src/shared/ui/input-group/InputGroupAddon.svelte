<script lang="ts">
  import { variants, type WithElementRef } from '#shared/lib/utils.js'
  import type { HTMLAttributes } from 'svelte/elements'

  let {
    ref = $bindable(null),
    class: className,
    align = 'inline-start',
    children,
    ...restProps
  }: WithElementRef<HTMLAttributes<HTMLDivElement>> & {
    /** Before or after the input, in the reading direction. */
    align?: 'inline-start' | 'inline-end'
  } = $props()

  const addonVariants = variants({
    base: 'flex h-full shrink-0 items-center gap-1.5 text-sm text-muted-foreground',
    variants: {
      align: {
        'inline-start': 'order-first ps-3',
        'inline-end': 'order-last pe-1.5',
      },
    },
    defaultVariants: {
      align: 'inline-start',
    },
  })
</script>

<!-- An icon, text, or InputGroup.Button before or after the input. -->
<div
  bind:this={ref}
  data-slot="input-group-addon"
  data-align={align}
  class={addonVariants({ align, class: className })}
  {...restProps}
>
  {@render children?.()}
</div>
