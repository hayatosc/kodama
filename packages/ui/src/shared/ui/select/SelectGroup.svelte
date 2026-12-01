<script lang="ts">
  import { cn, type WithElementRef } from '#shared/lib/utils.js'
  import type { HTMLOptgroupAttributes } from 'svelte/elements'

  let {
    ref = $bindable(null),
    class: className,
    children,
    ...restProps
  }: WithElementRef<HTMLOptgroupAttributes, HTMLOptGroupElement> = $props()
</script>

<!-- An <optgroup>; its `label` is the group's heading. -->
<optgroup
  bind:this={ref}
  data-slot="select-group"
  class={cn('pt-1.5 text-xs font-normal text-muted-foreground *:mt-1', className)}
  {...restProps}
>
  {@render children?.()}
</optgroup>
