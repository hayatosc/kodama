<script lang="ts">
  import ChevronDownIcon from '@lucide/svelte/icons/chevron-down'
  import { cn, type WithElementRef } from '#shared/lib/utils.js'
  import type { HTMLAttributes } from 'svelte/elements'

  let {
    ref = $bindable(null),
    class: className,
    children,
    ...restProps
  }: WithElementRef<HTMLAttributes<HTMLElement>> = $props()
</script>

<summary
  bind:this={ref}
  data-slot="accordion-trigger"
  class={cn(
    'flex min-h-11 items-center gap-2 rounded-md py-2',
    'text-sm font-semibold transition-colors hover:text-foreground/80',
    className,
  )}
  {...restProps}
>
  <ChevronDownIcon
    aria-hidden="true"
    strokeWidth={1.75}
    class={cn(
      'size-4 shrink-0 -rotate-90 text-muted-foreground rtl:rotate-90',
      'group-open/accordion:rotate-0 motion-safe:transition-transform motion-safe:duration-200',
    )}
  />
  {@render children?.()}
</summary>
