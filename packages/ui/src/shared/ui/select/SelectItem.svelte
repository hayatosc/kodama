<script lang="ts">
  import { cn, type WithElementRef } from '#shared/lib/utils.js'
  import type { HTMLOptionAttributes } from 'svelte/elements'

  let {
    ref = $bindable(null),
    class: className,
    children,
    ...restProps
  }: WithElementRef<HTMLOptionAttributes, HTMLOptionElement> = $props()

  const option = cn(
    'flex min-h-9 items-center gap-2 rounded-lg px-2 py-1.5 text-sm',
    'hover:bg-accent focus-visible:bg-accent focus-visible:-outline-offset-2',
    'checked:bg-accent checked:font-semibold',
    'disabled:cursor-not-allowed disabled:text-muted-foreground',
    'checkmark:order-1 checkmark:ms-auto',
  )
</script>

<!-- An <option>. Keep its text meaningful alone: the system menu shows only the text. -->
<option bind:this={ref} data-slot="select-item" class={cn(option, className)} {...restProps}>
  {@render children?.()}
</option>
