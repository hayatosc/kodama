<script lang="ts">
  import { cn, type WithElementRef } from '#shared/lib/utils.js'
  import type { HTMLAttributes } from 'svelte/elements'

  let {
    ref = $bindable(null),
    class: className,
    ...restProps
  }: WithElementRef<HTMLAttributes<HTMLHRElement>, HTMLHRElement> = $props()
</script>

<!-- An <hr>, which the HTML parser allows inside <select> between options and groups. -->
<hr
  bind:this={ref}
  data-slot="select-separator"
  class={cn(
    'base-select:-mx-1 base-select:my-1 base-select:border-0 base-select:border-t',
    className,
  )}
  {...restProps}
/>
