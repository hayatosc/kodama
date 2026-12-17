<script lang="ts">
  import { cn, type WithElementRef } from '#shared/lib/utils.js'
  import { setAccordionState } from './context.js'
  import type { HTMLAttributes } from 'svelte/elements'

  let {
    ref = $bindable(null),
    class: className,
    type = 'multiple',
    children,
    ...restProps
  }: WithElementRef<HTMLAttributes<HTMLDivElement>> & {
    type?: 'single' | 'multiple'
  } = $props()

  const id = $props.id()

  setAccordionState({
    get name() {
      return type === 'single' ? `accordion-${id}` : undefined
    },
  })
</script>

<div bind:this={ref} data-slot="accordion" class={cn('flex flex-col', className)} {...restProps}>
  {@render children?.()}
</div>
