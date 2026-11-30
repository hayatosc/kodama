<script lang="ts">
  import { cn, type WithElementRef } from '#shared/lib/utils.js'
  import type { HTMLOptionAttributes } from 'svelte/elements'

  let {
    ref = $bindable(null),
    class: className,
    children,
    ...restProps
  }: WithElementRef<HTMLOptionAttributes, HTMLOptionElement> = $props()
</script>

<!-- An <option>. Keep its text meaningful alone: the system menu shows only the text. -->
<option
  bind:this={ref}
  data-slot="select-item"
  class={cn(
    'base-select:flex base-select:min-h-9 base-select:cursor-pointer base-select:items-center base-select:gap-2 base-select:rounded-lg base-select:px-2 base-select:py-1.5 base-select:text-sm',
    'base-select:text-foreground base-select:checked:bg-accent base-select:checked:font-semibold base-select:hover:bg-accent base-select:focus-visible:bg-accent',
    'base-select:focus-visible:outline-2 base-select:focus-visible:-outline-offset-2 base-select:focus-visible:outline-ring',
    'base-select:disabled:cursor-not-allowed base-select:disabled:text-muted-foreground',
    'base-select:checkmark:order-1 base-select:checkmark:ms-auto',
    className,
  )}
  {...restProps}
>
  {@render children?.()}
</option>
