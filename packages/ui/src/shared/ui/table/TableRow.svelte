<script lang="ts">
  import { cn, type WithElementRef } from '#shared/lib/utils.js'
  import type { HTMLAttributes } from 'svelte/elements'

  let {
    ref = $bindable(null),
    class: className,
    children,
    ...restProps
  }: WithElementRef<HTMLAttributes<HTMLTableRowElement>, HTMLTableRowElement> = $props()
</script>

<tr
  bind:this={ref}
  data-slot="table-row"
  class={cn(
    'transition-colors hover:bg-accent/60',
    // A selected row is more than a darker hover: a bar in the text color marks its start edge.
    'has-aria-selected:bg-accent has-aria-selected:inset-shadow-selected',
    'forced-colors:has-aria-selected:bg-highlight forced-colors:has-aria-selected:text-highlight-text',
    className,
  )}
  {...restProps}
>
  {@render children?.()}
</tr>
