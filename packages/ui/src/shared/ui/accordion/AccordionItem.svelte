<script lang="ts">
  import { cn, type WithElementRef } from '#shared/lib/utils.js'
  import { getAccordionState } from './context.js'
  import type { HTMLDetailsAttributes } from 'svelte/elements'

  let {
    ref = $bindable(null),
    open = $bindable(false),
    class: className,
    children,
    ...restProps
  }: WithElementRef<HTMLDetailsAttributes, HTMLDetailsElement> = $props()

  const accordion = getAccordionState()

  const disclosure = cn(
    'details-content:overflow-x-visible details-content:overflow-y-clip details-content:contain-layout details-content:allow-keywords not-open:details-content:h-0 open:details-content:[overflow-clip-margin:0.375rem]',
    'motion-safe:not-open:details-content:transition-[block-size,content-visibility] motion-safe:open:details-content:transition-[block-size]',
    'motion-safe:details-content:transition-discrete motion-safe:details-content:duration-200 motion-safe:details-content:ease-in-out',
  )
</script>

<details
  bind:this={ref}
  bind:open
  name={accordion?.name}
  data-slot="accordion-item"
  class={cn('border-b', disclosure, className)}
  {...restProps}
>
  {@render children?.()}
</details>
