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
  class={cn(
    'base-select:pt-1.5 base-select:text-xs base-select:font-normal base-select:text-muted-foreground base-select:*:mt-1',
    className,
  )}
  {...restProps}
>
  {@render children?.()}
</optgroup>
