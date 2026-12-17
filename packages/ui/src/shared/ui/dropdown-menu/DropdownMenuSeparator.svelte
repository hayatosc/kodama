<script lang="ts">
  import { cn, type WithElementRef } from '#shared/lib/utils.js'
  import type { HTMLAttributes } from 'svelte/elements'

  let {
    ref = $bindable(null),
    class: className,
    ...restProps
  }: WithElementRef<HTMLAttributes<HTMLHRElement>, HTMLHRElement> = $props()
</script>

<hr
  bind:this={ref}
  data-slot="dropdown-menu-separator"
  class={cn('-mx-1 my-1 h-0 border-0 border-t', className)}
  {...restProps}
/>
