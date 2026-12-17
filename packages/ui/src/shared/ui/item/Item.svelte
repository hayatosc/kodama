<script lang="ts">
  import { cn, type WithElementRef } from '#shared/lib/utils.js'
  import { isInItemGroup } from './context.js'
  import { itemVariants, type ItemSize, type ItemVariant } from './variants.js'
  import type { HTMLAttributes } from 'svelte/elements'

  let {
    ref = $bindable(null),
    class: className,
    variant = 'plain',
    size = 'default',
    children,
    ...restProps
  }: WithElementRef<HTMLAttributes<HTMLElement>> & {
    variant?: ItemVariant
    size?: ItemSize
  } = $props()

  const inGroup = isInItemGroup()
</script>

<svelte:element
  this={inGroup ? 'li' : 'div'}
  bind:this={ref}
  data-slot="item"
  class={cn(
    itemVariants({ variant, size }),
    'relative transition-colors has-[[data-slot=item-title]>:is(a,button):hover]:bg-accent',
    className,
  )}
  {...restProps}
>
  {@render children?.()}
</svelte:element>
