<script lang="ts">
  import { cn, type WithElementRef } from '#shared/lib/utils.js'
  import type { HTMLAttributes } from 'svelte/elements'

  let {
    ref = $bindable(null),
    class: className,
    children,
    ...restProps
  }: WithElementRef<HTMLAttributes<HTMLElement>> = $props()

  const keycap = cn(
    'inline-flex h-5 min-w-5 items-center justify-center gap-1 px-1.5',
    'rounded-sm border border-b-2 bg-background font-mono text-xs leading-none icon:size-3',
  )
</script>

<!-- design/components/Kbd: 20px high, a 2px bottom edge, mono at 11px. -->
<kbd bind:this={ref} data-slot="keyboard-key" class={cn(keycap, className)} {...restProps}>
  {@render children?.()}
</kbd>
